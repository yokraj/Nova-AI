"""Isolated Embedding Worker Script.

Runs inside isolated Python 3.11 environment (.venv-stt) using fastembed ONNX runtime.
Generates real local semantic embedding vectors and outputs JSON to stdout.
"""

import sys
import json
import argparse
import os

try:
    from fastembed import TextEmbedding
except ImportError:
    print(json.dumps({"error": "fastembed is not installed in isolated environment.", "success": False}))
    sys.exit(1)

# Global lazy cached model
_MODEL_CACHE = None


def get_model(model_name: str = "BAAI/bge-small-en-v1.5", local_files_only: bool = False):
    global _MODEL_CACHE
    if _MODEL_CACHE is None or _MODEL_CACHE[0] != (model_name, local_files_only):
        kwargs = {"local_files_only": True} if local_files_only else {}
        _MODEL_CACHE = ((model_name, local_files_only), TextEmbedding(model_name=model_name, **kwargs))
    return _MODEL_CACHE[1]


def main():
    parser = argparse.ArgumentParser(description="Isolated Embedding Worker")
    parser.add_argument("--text", help="Single text input to embed")
    parser.add_argument("--batch_file", help="Path to JSON file containing list of texts")
    parser.add_argument("--model", default="BAAI/bge-small-en-v1.5", help="Embedding model name")
    parser.add_argument("--expected_dim", type=int, default=0, help="Required embedding vector dimension (0 skips check)")
    parser.add_argument("--local_files_only", action="store_true", help="Restrict model loading strictly to local cache")
    args = parser.parse_args()

    try:
        model = get_model(args.model, local_files_only=bool(args.local_files_only))

        if args.text:
            embeddings = list(model.embed([args.text]))
            vec = [float(x) for x in embeddings[0]]
            if args.expected_dim and len(vec) != args.expected_dim:
                print(
                    json.dumps(
                        {
                            "error": f"Dimension mismatch from '{args.model}': got {len(vec)}, expected {args.expected_dim}.",
                            "success": False,
                        }
                    )
                )
                sys.exit(1)
            print(json.dumps({"embedding": vec, "dimension": len(vec), "success": True}))
        elif args.batch_file and os.path.exists(args.batch_file):
            with open(args.batch_file, "r", encoding="utf-8") as f:
                texts = json.load(f)
            embeddings = list(model.embed(texts))
            vecs = [[float(x) for x in emb] for emb in embeddings]
            if args.expected_dim and any(len(v) != args.expected_dim for v in vecs):
                got_dim = len(vecs[0]) if vecs else 0
                print(
                    json.dumps(
                        {
                            "error": f"Dimension mismatch from '{args.model}': got {got_dim}, expected {args.expected_dim}.",
                            "success": False,
                        }
                    )
                )
                sys.exit(1)
            print(json.dumps({"embeddings": vecs, "dimension": len(vecs[0]) if vecs else 0, "success": True}))
        else:
            print(json.dumps({"error": "No valid text or batch file provided.", "success": False}))
            sys.exit(1)
    except Exception as e:
        print(json.dumps({"error": f"Embedding generation failed: {str(e)}", "success": False}))
        sys.exit(1)


if __name__ == "__main__":
    main()
