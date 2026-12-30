"""Local Document Ingestion & Structure-Aware Chunking (V1.6.8).

Supports TXT, Markdown (heading-aware), and DOCX (stdlib zipfile + XML) with
zero external dependencies. PDF uses pypdf only if already installed; otherwise
fails closed with PDF_PARSER_UNAVAILABLE.
"""

import io
import os
import re
from typing import Any, Dict, List, Optional, Tuple
import xml.etree.ElementTree as ET
import zipfile

from app.rag.document_store import (
    KnowledgeDocumentStore,
    compute_sha256_bytes,
    compute_sha256_text,
)

MAX_DOCUMENT_BYTES = int(os.getenv("NOVA_KNOWLEDGE_MAX_BYTES", str(10 * 1024 * 1024)))
SUPPORTED_EXTENSIONS = {".txt", ".md", ".markdown", ".docx", ".pdf"}
_WORD_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_MD_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")


class DocumentIngestionError(Exception):
    """Structured error raised when document parsing, validation, or indexing fails."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _safe_filename(filename: str) -> str:
    base = os.path.basename((filename or "").replace("\\", "/")).strip()
    if not base or base in (".", ".."):
        raise DocumentIngestionError("INVALID_FILENAME", "Document filename is invalid.")
    return base


def _validate_extension(filename: str) -> str:
    _, ext = os.path.splitext(filename.lower())
    if ext not in SUPPORTED_EXTENSIONS:
        raise DocumentIngestionError(
            "UNSUPPORTED_FORMAT",
            f"Unsupported document format '{ext}'. Supported: {', '.join(sorted(SUPPORTED_EXTENSIONS))}.",
        )
    return ext


def _decode_text_bytes(raw_bytes: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("latin-1")


def _extract_markdown_sections(text: str) -> List[Tuple[Optional[str], str, int]]:
    """Splits Markdown into (section_heading, block_text, char_start) preserving heading hierarchy."""
    sections: List[Tuple[Optional[str], str, int]] = []
    heading_stack: List[Tuple[int, str]] = []
    current_lines: List[str] = []
    block_start = 0
    offset = 0

    def _current_heading() -> Optional[str]:
        return " > ".join(h for _, h in heading_stack) if heading_stack else None

    for raw_line in text.splitlines(keepends=True):
        line_no_nl = raw_line.rstrip("\r\n")
        m = _MD_HEADING_RE.match(line_no_nl)
        if m:
            block = "".join(current_lines).strip()
            if block:
                sections.append((_current_heading(), block, block_start))
            level = len(m.group(1))
            title = m.group(2).strip()
            while heading_stack and heading_stack[-1][0] >= level:
                heading_stack.pop()
            heading_stack.append((level, title))
            current_lines = []
            block_start = offset + len(raw_line)
        else:
            if not current_lines:
                block_start = offset
            current_lines.append(raw_line)
        offset += len(raw_line)

    tail = "".join(current_lines).strip()
    if tail:
        sections.append((_current_heading(), tail, block_start))
    return sections


def _extract_docx_sections(raw_bytes: bytes) -> List[Tuple[Optional[str], str, int]]:
    """Extracts paragraphs & heading styles from a DOCX archive using stdlib zipfile + XML."""
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes))
    except zipfile.BadZipFile as exc:
        raise DocumentIngestionError("MALFORMED_DOCX", "DOCX file is not a valid ZIP archive.") from exc

    with zf:
        if "word/document.xml" not in zf.namelist():
            raise DocumentIngestionError("MALFORMED_DOCX", "DOCX archive is missing word/document.xml.")
        try:
            xml_bytes = zf.read("word/document.xml")
            root = ET.fromstring(xml_bytes)
        except Exception as exc:
            raise DocumentIngestionError("MALFORMED_DOCX", "Failed to parse DOCX word/document.xml.") from exc

    sections: List[Tuple[Optional[str], str, int]] = []
    current_heading: Optional[str] = None
    buf: List[str] = []
    offset = 0
    block_start = 0

    for para in root.iter(f"{_WORD_NS}p"):
        texts = [t.text for t in para.iter(f"{_WORD_NS}t") if t.text]
        para_text = "".join(texts).strip()
        if not para_text:
            continue

        is_heading = False
        p_style = para.find(f"{_WORD_NS}pPr/{_WORD_NS}pStyle")
        if p_style is not None:
            val = (p_style.attrib.get(f"{_WORD_NS}val") or "").lower()
            if val.startswith("heading") or val in ("title", "subtitle"):
                is_heading = True

        if is_heading:
            if buf:
                block = "\n".join(buf).strip()
                if block:
                    sections.append((current_heading, block, block_start))
                buf = []
            current_heading = para_text
            block_start = offset
        else:
            if not buf:
                block_start = offset
            buf.append(para_text)
        offset += len(para_text) + 1

    if buf:
        block = "\n".join(buf).strip()
        if block:
            sections.append((current_heading, block, block_start))
    return sections


MAX_PDF_PAGES = int(os.getenv("NOVA_KNOWLEDGE_MAX_PDF_PAGES", "100"))
MAX_PDF_CHARS = int(os.getenv("NOVA_KNOWLEDGE_MAX_PDF_CHARS", "500000"))


def _extract_pdf_sections(raw_bytes: bytes) -> List[Tuple[Optional[str], str, int]]:
    """Extracts PDF page text only if pypdf is already installed; enforces page, char, and encryption guards."""
    try:
        import pypdf  # type: ignore[import-not-found]
    except ImportError as exc:
        raise DocumentIngestionError(
            "PDF_PARSER_UNAVAILABLE",
            "PDF parsing requires 'pypdf', which is not installed in this environment.",
        ) from exc

    try:
        reader = pypdf.PdfReader(io.BytesIO(raw_bytes))
    except Exception as exc:
        raise DocumentIngestionError("MALFORMED_PDF", "Failed to read PDF document.") from exc

    if getattr(reader, "is_encrypted", False):
        raise DocumentIngestionError(
            "PDF_ENCRYPTED",
            "Encrypted or password-protected PDFs cannot be indexed.",
        )

    page_count = len(reader.pages)
    if page_count == 0:
        raise DocumentIngestionError("EMPTY_DOCUMENT", "PDF contains zero pages.")
    if page_count > MAX_PDF_PAGES:
        raise DocumentIngestionError(
            "PDF_PAGE_LIMIT_EXCEEDED",
            f"PDF exceeds maximum allowed page limit of {MAX_PDF_PAGES} pages (got {page_count}).",
        )

    sections: List[Tuple[Optional[str], str, int]] = []
    offset = 0
    total_chars = 0
    for idx, page in enumerate(reader.pages, 1):
        try:
            txt = (page.extract_text() or "").strip()
        except Exception as exc:
            raise DocumentIngestionError("MALFORMED_PDF", f"Failed to extract text from PDF page {idx}.") from exc
        if txt:
            total_chars += len(txt)
            if total_chars > MAX_PDF_CHARS:
                raise DocumentIngestionError(
                    "PDF_TEXT_LIMIT_EXCEEDED",
                    f"Extracted PDF text exceeds limit of {MAX_PDF_CHARS} characters.",
                )
            sections.append((f"Page {idx}", txt, offset))
            offset += len(txt) + 1

    if not sections:
        raise DocumentIngestionError(
            "PDF_NO_EXTRACTABLE_TEXT",
            "PDF contains no extractable text layer (scanned/image-only PDFs require OCR, which is not supported).",
        )
    return sections


def extract_document_sections(filename: str, raw_bytes: bytes) -> Tuple[str, str, List[Tuple[Optional[str], str, int]]]:
    """Validates and extracts structured sections from TXT, MD, DOCX, or PDF bytes."""
    safe_name = _safe_filename(filename)
    ext = _validate_extension(safe_name)
    if not raw_bytes:
        raise DocumentIngestionError("EMPTY_DOCUMENT", "Document content is empty.")
    if len(raw_bytes) > MAX_DOCUMENT_BYTES:
        raise DocumentIngestionError(
            "DOCUMENT_TOO_LARGE",
            f"Document exceeds maximum allowed size of {MAX_DOCUMENT_BYTES} bytes.",
        )

    if ext in (".md", ".markdown"):
        text = _decode_text_bytes(raw_bytes)
        sections = _extract_markdown_sections(text)
        file_type = "markdown"
    elif ext == ".txt":
        text = _decode_text_bytes(raw_bytes)
        stripped = text.strip()
        sections = [(None, stripped, 0)] if stripped else []
        file_type = "txt"
    elif ext == ".docx":
        sections = _extract_docx_sections(raw_bytes)
        file_type = "docx"
    elif ext == ".pdf":
        sections = _extract_pdf_sections(raw_bytes)
        file_type = "pdf"
    else:
        raise DocumentIngestionError("UNSUPPORTED_FORMAT", f"Unsupported extension: {ext}")

    if not sections:
        raise DocumentIngestionError("NO_EXTRACTABLE_TEXT", "Document contains no extractable text.")
    return safe_name, file_type, sections


def chunk_sections(
    sections: List[Tuple[Optional[str], str, int]],
    chunk_size: int = 600,
    chunk_overlap: int = 100,
) -> List[Dict[str, Any]]:
    """Structure-aware sliding-window chunking preserving section and char offsets."""
    safe_size = max(100, min(4000, int(chunk_size)))
    safe_overlap = max(0, min(safe_size // 2, int(chunk_overlap)))
    step = max(1, safe_size - safe_overlap)

    chunks: List[Dict[str, Any]] = []
    chunk_index = 0
    for section, block, base_offset in sections:
        clean_block = (block or "").strip()
        if not clean_block:
            continue
        if len(clean_block) <= safe_size:
            chunks.append(
                {
                    "chunk_index": chunk_index,
                    "section": section,
                    "char_start": base_offset,
                    "char_end": base_offset + len(clean_block),
                    "content": clean_block,
                    "chunk_hash": compute_sha256_text(clean_block),
                }
            )
            chunk_index += 1
            continue

        pos = 0
        while pos < len(clean_block):
            end = min(len(clean_block), pos + safe_size)
            # Snap to whitespace boundary when possible to avoid splitting words
            if end < len(clean_block):
                ws = clean_block.rfind(" ", pos + safe_size // 2, end)
                if ws != -1:
                    end = ws
            piece = clean_block[pos:end].strip()
            if piece:
                chunks.append(
                    {
                        "chunk_index": chunk_index,
                        "section": section,
                        "char_start": base_offset + pos,
                        "char_end": base_offset + end,
                        "content": piece,
                        "chunk_hash": compute_sha256_text(piece),
                    }
                )
                chunk_index += 1
            if end >= len(clean_block):
                break
            pos = max(pos + 1, end - safe_overlap if end - pos > safe_overlap else pos + step)

    return chunks


async def ingest_document(
    *,
    store: KnowledgeDocumentStore,
    embedding_provider: Any,
    owner_user_id: str,
    filename: str,
    raw_bytes: bytes,
    title: Optional[str] = None,
    source_key: Optional[str] = None,
    workspace: str = "Nova",
    project: Optional[str] = None,
    chunk_size: int = 600,
    chunk_overlap: int = 100,
) -> Dict[str, Any]:
    """Full verified ingestion pipeline: parse -> chunk -> skip-if-unchanged -> embed -> atomic commit."""
    if not owner_user_id or not str(owner_user_id).strip():
        raise DocumentIngestionError("OWNER_REQUIRED", "Authenticated owner_user_id is required.")

    safe_name, file_type, sections = extract_document_sections(filename, raw_bytes)
    content_hash = compute_sha256_bytes(raw_bytes)
    effective_key = (source_key or safe_name).strip()
    effective_title = (title or safe_name).strip()

    # Incremental skip: avoid re-embedding when exact owner/source_key/workspace hash matches
    existing = store.get_document_by_source_key(owner_user_id, effective_key, workspace=workspace)
    if existing and existing["content_hash"] == content_hash:
        return {"status": "unchanged", "document": existing, "chunks_indexed": 0}

    chunks = chunk_sections(sections, chunk_size=chunk_size, chunk_overlap=chunk_overlap)
    if not chunks:
        raise DocumentIngestionError("NO_CHUNKS_PRODUCED", "Document produced zero text chunks.")

    # Generate embeddings for every chunk before touching DB
    vectors = []
    for chk in chunks:
        embed_input = f"{effective_title}\n{chk['section'] or ''}\n{chk['content']}".strip()
        try:
            vec = await embedding_provider.generate_vector(embed_input)
        except Exception as exc:
            raise DocumentIngestionError(
                "EMBEDDING_FAILED",
                f"Failed to generate local embedding for chunk {chk['chunk_index']}: {type(exc).__name__}",
            ) from exc
        vectors.append(vec)

    total_chars = sum(len(s[1]) for s in sections)
    return store.upsert_document_atomic(
        owner_user_id=owner_user_id,
        source_key=effective_key,
        title=effective_title,
        file_type=file_type,
        content_hash=content_hash,
        char_count=total_chars,
        embedding_model=getattr(embedding_provider, "model_name", "nomic-embed-text:latest"),
        chunks=chunks,
        vectors=vectors,
        workspace=workspace,
        project=project,
    )
