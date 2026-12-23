"""Generates a rigged, Pixar-style stylized full-body 3D Red Panda glTF 2.0 (.glb).

Includes:
- Procedural PBR textures (fur albedo, tangent-space fur normal map, iris/pupil eye map)
- Sculpted organic meshes with vertex-color shading gradients
- Preserved node hierarchy and all 15 animation clips

Uses only Python standard library (json, math, random, struct, zlib, pathlib).
Output: apps/frontend/public/models/red_panda.glb
"""

from __future__ import annotations

import json
import math
from pathlib import Path
import random
import struct
from typing import Callable, Dict, List, Tuple
import zlib


# ---------------------------------------------------------------------------
# Minimal pure-Python PNG encoder (RGBA / RGB)
# ---------------------------------------------------------------------------
def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def _encode_png_rgb(width: int, height: int, pixels: bytes) -> bytes:
    raw = bytearray()
    stride = width * 3
    for y in range(height):
        raw.append(0)  # filter type 0
        raw.extend(pixels[y * stride : (y + 1) * stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def _clamp_byte(v: float) -> int:
    return max(0, min(255, int(round(v))))


def _make_fur_textures(
    base_rgb: Tuple[float, float, float],
    tip_rgb: Tuple[float, float, float],
    root_rgb: Tuple[float, float, float],
    seed: int,
    size: int = 128,
) -> Tuple[bytes, bytes]:
    """Generate tiled fur-strand albedo PNG and tangent-space normal map PNG."""
    rng = random.Random(seed)
    # Heightfield of directional fur strands (vertical V = along hair)
    height = [[0.0] * size for _ in range(size)]
    num_strands = size * 18
    for _ in range(num_strands):
        cx = rng.uniform(0, size)
        cy = rng.uniform(0, size)
        length = rng.uniform(8.0, 20.0)
        amp = rng.uniform(0.35, 1.0)
        lean = rng.uniform(-0.18, 0.18)
        steps = int(length)
        for s in range(steps):
            t = s / max(1, steps - 1)
            envelope = math.sin(math.pi * t)
            px = int(cx + lean * s) % size
            py = int(cy + s) % size
            val = amp * envelope
            height[py][px] = max(height[py][px], val)
            height[py][(px + 1) % size] = max(height[py][(px + 1) % size], val * 0.55)

    # Smooth slightly for plush softness
    smooth = [[0.0] * size for _ in range(size)]
    for y in range(size):
        ym = (y - 1) % size
        yp = (y + 1) % size
        for x in range(size):
            xm = (x - 1) % size
            xp = (x + 1) % size
            smooth[y][x] = (
                height[y][x] * 0.45
                + (height[ym][x] + height[yp][x]) * 0.175
                + (height[y][xm] + height[y][xp]) * 0.10
            )

    albedo_bytes = bytearray()
    normal_bytes = bytearray()
    strength = 2.4

    for y in range(size):
        ym = (y - 1) % size
        yp = (y + 1) % size
        for x in range(size):
            xm = (x - 1) % size
            xp = (x + 1) % size
            h = smooth[y][x]
            # Mix root -> base -> tip
            if h < 0.45:
                k = h / 0.45
                r = root_rgb[0] * (1 - k) + base_rgb[0] * k
                g = root_rgb[1] * (1 - k) + base_rgb[1] * k
                b = root_rgb[2] * (1 - k) + base_rgb[2] * k
            else:
                k = (h - 0.45) / 0.55
                r = base_rgb[0] * (1 - k) + tip_rgb[0] * k
                g = base_rgb[1] * (1 - k) + tip_rgb[1] * k
                b = base_rgb[2] * (1 - k) + tip_rgb[2] * k
            albedo_bytes.extend([_clamp_byte(r * 255), _clamp_byte(g * 255), _clamp_byte(b * 255)])

            dx = (smooth[y][xp] - smooth[y][xm]) * strength
            dy = (smooth[yp][x] - smooth[ym][x]) * strength
            nx, ny, nz = -dx, -dy, 1.0
            inv = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
            nx, ny, nz = nx / inv, ny / inv, nz / inv
            normal_bytes.extend([
                _clamp_byte((nx * 0.5 + 0.5) * 255),
                _clamp_byte((ny * 0.5 + 0.5) * 255),
                _clamp_byte((nz * 0.5 + 0.5) * 255),
            ])

    return _encode_png_rgb(size, size, bytes(albedo_bytes)), _encode_png_rgb(size, size, bytes(normal_bytes))


def _make_eye_texture(size: int = 128) -> bytes:
    """Generate a soulful Pixar-style amber-chestnut iris + deep pupil texture."""
    pixels = bytearray()
    cx = cy = (size - 1) * 0.5
    for y in range(size):
        for x in range(size):
            # Map UV to front-facing hemisphere
            dx = (x - cx) / (size * 0.5)
            dy = (y - cy) / (size * 0.5)
            r = math.sqrt(dx * dx + dy * dy)
            ang = math.atan2(dy, dx)
            if r < 0.25:
                # Deep glossy pupil
                col = (0.015, 0.012, 0.015)
            elif r < 0.52:
                # Rich warm amber-chestnut iris with radial fibers
                t = (r - 0.25) / 0.27
                fiber = 0.85 + 0.15 * math.sin(ang * 24.0 + r * 12.0)
                limbal = 1.0 - 0.45 * (t ** 2.2)
                col = (
                    0.46 * fiber * limbal,
                    0.21 * fiber * limbal,
                    0.06 * fiber * limbal,
                )
            elif r < 0.58:
                # Dark limbal ring
                col = (0.04, 0.025, 0.02)
            else:
                # Subtle dark-warm sclera (red panda eyes look dark & round)
                col = (0.055, 0.038, 0.032)

            # Soft baked secondary catchlight (lower-right warm bounce)
            d2 = math.sqrt((dx - 0.24) ** 2 + (dy - 0.24) ** 2)
            if d2 < 0.08:
                blend = 1.0 - (d2 / 0.08) ** 2
                col = (
                    col[0] + (0.95 - col[0]) * blend * 0.65,
                    col[1] + (0.90 - col[1]) * blend * 0.65,
                    col[2] + (0.85 - col[2]) * blend * 0.65,
                )

            pixels.extend([_clamp_byte(col[0] * 255), _clamp_byte(col[1] * 255), _clamp_byte(col[2] * 255)])
    return _encode_png_rgb(size, size, bytes(pixels))


# ---------------------------------------------------------------------------
# Math & Sculpted Mesh Builders
# ---------------------------------------------------------------------------
def _quat_from_euler(rx: float, ry: float, rz: float) -> List[float]:
    cx, sx = math.cos(rx * 0.5), math.sin(rx * 0.5)
    cy, sy = math.cos(ry * 0.5), math.sin(ry * 0.5)
    cz, sz = math.cos(rz * 0.5), math.sin(rz * 0.5)
    return [
        sx * cy * cz - cx * sy * sz,
        cx * sy * cz + sx * cy * sz,
        cx * cy * sz - sx * sy * cz,
        cx * cy * cz + sx * sy * sz,
    ]


def _compute_smooth_normals(positions: List[float], indices: List[int]) -> List[float]:
    n_verts = len(positions) // 3
    nx = [0.0] * n_verts
    ny = [0.0] * n_verts
    nz = [0.0] * n_verts
    for k in range(0, len(indices), 3):
        i0, i1, i2 = indices[k], indices[k + 1], indices[k + 2]
        x0, y0, z0 = positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]
        x1, y1, z1 = positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]
        x2, y2, z2 = positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]
        ux, uy, uz = x1 - x0, y1 - y0, z1 - z0
        vx, vy, vz = x2 - x0, y2 - y0, z2 - z0
        fx = uy * vz - uz * vy
        fy = uz * vx - ux * vz
        fz = ux * vy - uy * vx
        for idx in (i0, i1, i2):
            nx[idx] += fx
            ny[idx] += fy
            nz[idx] += fz

    normals: List[float] = []
    for i in range(n_verts):
        length = math.sqrt(nx[i] ** 2 + ny[i] ** 2 + nz[i] ** 2) or 1.0
        normals.extend([nx[i] / length, ny[i] / length, nz[i] / length])
    return normals


def _make_sculpted_mesh(
    rx: float,
    ry: float,
    rz: float,
    lat_steps: int = 24,
    lon_steps: int = 32,
    deform: Callable[[float, float, float, float, float], Tuple[float, float, float]] | None = None,
    color_fn: Callable[[float, float, float], Tuple[float, float, float]] | None = None,
    uv_scale: Tuple[float, float] = (2.0, 2.0),
    planar_front_uv: bool = False,
) -> Tuple[List[float], List[float], List[float], List[float], List[int]]:
    """Build a high-resolution UV-mapped sculpted organic mesh with vertex colors."""
    positions: List[float] = []
    uvs: List[float] = []
    colors: List[float] = []
    indices: List[int] = []

    for i in range(lat_steps + 1):
        v = i / lat_steps
        theta = math.pi * v
        sin_t = math.sin(theta)
        cos_t = math.cos(theta)
        for j in range(lon_steps + 1):
            u = j / lon_steps
            phi = 2.0 * math.pi * u
            # Standard unit sphere with +Z facing forward at phi = pi/2
            sx = sin_t * math.cos(phi)
            sy = cos_t
            sz = sin_t * math.sin(phi)

            px, py, pz = sx * rx, sy * ry, sz * rz
            if deform is not None:
                px, py, pz = deform(px, py, pz, theta, phi)

            positions.extend([px, py, pz])
            if planar_front_uv:
                uvs.extend([0.5 + (px / max(rx, 1e-4)) * 0.5, 0.5 - (py / max(ry, 1e-4)) * 0.5])
            else:
                uvs.extend([u * uv_scale[0], v * uv_scale[1]])

            if color_fn is not None:
                c = color_fn(px, py, pz)
                colors.extend([c[0], c[1], c[2], 1.0])
            else:
                colors.extend([1.0, 1.0, 1.0, 1.0])

    stride = lon_steps + 1
    for i in range(lat_steps):
        for j in range(lon_steps):
            a = i * stride + j
            b = a + stride
            indices.extend([a, b, a + 1, b, b + 1, a + 1])

    normals = _compute_smooth_normals(positions, indices)
    return positions, normals, uvs, colors, indices


def _make_rounded_ear(
    width: float,
    height: float,
    depth: float,
    lat_steps: int = 20,
    lon_steps: int = 24,
    is_inner: bool = False,
) -> Tuple[List[float], List[float], List[float], List[float], List[int]]:
    """Sculpted rounded-triangular Pixar red panda ear with soft curved rim."""
    positions: List[float] = []
    uvs: List[float] = []
    colors: List[float] = []
    indices: List[int] = []

    for i in range(lat_steps + 1):
        v = i / lat_steps  # 0 at tip, 1 at base
        theta = math.pi * v
        sin_t = math.sin(theta)
        # Height from 0 (base) to height (tip): map v=0 -> top, v=1 -> base
        y_norm = (1.0 - v)  # 1 at tip, 0 at base
        # Broad rounded base, softly rounded tip
        profile = math.sin(y_norm * math.pi * 0.85 + 0.15) * (0.42 + 0.58 * (1.0 - y_norm * 0.68))
        for j in range(lon_steps + 1):
            u = j / lon_steps
            phi = 2.0 * math.pi * u
            ca = math.cos(phi)
            sa = math.sin(phi)
            px = ca * width * profile * (0.92 + 0.08 * sin_t)
            py = y_norm * height
            pz = sa * depth * profile
            # Gentle concave scoop on the front (+Z) for outer/inner ear
            if sa > 0:
                scoop = sa * (1.0 - y_norm * 0.35) * math.sin(y_norm * math.pi)
                pz -= scoop * depth * (0.45 if not is_inner else 0.25)
            # Slight backward curl at tip
            pz -= (y_norm ** 2) * 0.028

            positions.extend([px, py, pz])
            uvs.extend([u * 1.5, v * 1.5])
            if is_inner:
                # Warm peachy-cream inner ear fading darker near base
                shade = 0.86 + 0.14 * y_norm
                colors.extend([shade, shade * 0.96, shade * 0.92, 1.0])
            else:
                # Cream-tipped rim highlight near outer upper edge
                rim = max(0.0, (y_norm - 0.55) / 0.45) * 0.22
                colors.extend([1.0 + rim * 0.18, 1.0 + rim * 0.65, 1.0 + rim * 0.9, 1.0])

    stride = lon_steps + 1
    for i in range(lat_steps):
        for j in range(lon_steps):
            a = i * stride + j
            b = a + stride
            indices.extend([a, b, a + 1, b, b + 1, a + 1])

    normals = _compute_smooth_normals(positions, indices)
    return positions, normals, uvs, colors, indices


def _make_hood_eyelid(
    rx: float,
    ry: float,
    rz: float,
    lat_steps: int = 12,
    lon_steps: int = 20,
) -> Tuple[List[float], List[float], List[float], List[float], List[int]]:
    """Curved upper-eyelid dome that closes cleanly over the eye."""
    return _make_sculpted_mesh(
        rx,
        ry,
        rz,
        lat_steps,
        lon_steps,
        deform=lambda x, y, z, th, ph: (
            x,
            y * 0.95 + 0.004,
            z * 1.04,
        ),
        color_fn=lambda x, y, z: (0.94, 0.88, 0.82),
        uv_scale=(1.0, 1.0),
    )


def build_red_panda_glb(output_path: Path) -> None:
    buf = bytearray()
    buffer_views: List[dict] = []
    accessors: List[dict] = []
    images: List[dict] = []
    textures: List[dict] = []

    def add_bytes(raw: bytes, target: int | None = None) -> int:
        while len(buf) % 4 != 0:
            buf.append(0)
        offset = len(buf)
        buf.extend(raw)
        bv: dict = {"buffer": 0, "byteOffset": offset, "byteLength": len(raw)}
        if target is not None:
            bv["target"] = target
        buffer_views.append(bv)
        return len(buffer_views) - 1

    def add_png_texture(png_bytes: bytes, name: str) -> int:
        bv = add_bytes(png_bytes)
        img_idx = len(images)
        images.append({"bufferView": bv, "mimeType": "image/png", "name": name})
        tex_idx = len(textures)
        textures.append({"sampler": 0, "source": img_idx})
        return tex_idx

    def add_vec2_accessor(data: List[float], target: int | None = None) -> int:
        raw = struct.pack(f"<{len(data)}f", *data)
        bv = add_bytes(raw, target)
        accessors.append(
            {
                "bufferView": bv,
                "componentType": 5126,
                "count": len(data) // 2,
                "type": "VEC2",
            }
        )
        return len(accessors) - 1

    def add_vec3_accessor(data: List[float], target: int | None = None) -> int:
        raw = struct.pack(f"<{len(data)}f", *data)
        bv = add_bytes(raw, target)
        xs = data[0::3]
        ys = data[1::3]
        zs = data[2::3]
        accessors.append(
            {
                "bufferView": bv,
                "componentType": 5126,
                "count": len(data) // 3,
                "type": "VEC3",
                "min": [min(xs), min(ys), min(zs)],
                "max": [max(xs), max(ys), max(zs)],
            }
        )
        return len(accessors) - 1

    def add_vec4_accessor(data: List[float], target: int | None = None) -> int:
        raw = struct.pack(f"<{len(data)}f", *data)
        bv = add_bytes(raw, target)
        accessors.append(
            {
                "bufferView": bv,
                "componentType": 5126,
                "count": len(data) // 4,
                "type": "VEC4",
            }
        )
        return len(accessors) - 1

    def add_scalar_accessor(data: List[float], with_bounds: bool = True) -> int:
        raw = struct.pack(f"<{len(data)}f", *data)
        bv = add_bytes(raw)
        acc: dict = {
            "bufferView": bv,
            "componentType": 5126,
            "count": len(data),
            "type": "SCALAR",
        }
        if with_bounds:
            acc["min"] = [min(data)]
            acc["max"] = [max(data)]
        accessors.append(acc)
        return len(accessors) - 1

    def add_index_accessor(indices: List[int]) -> int:
        raw = struct.pack(f"<{len(indices)}H", *indices)
        bv = add_bytes(raw, target=34963)
        accessors.append(
            {
                "bufferView": bv,
                "componentType": 5123,
                "count": len(indices),
                "type": "SCALAR",
                "min": [min(indices)],
                "max": [max(indices)],
            }
        )
        return len(accessors) - 1

    # Generate procedural PBR textures
    russet_alb, fur_norm = _make_fur_textures(
        base_rgb=(0.82, 0.30, 0.085),
        tip_rgb=(0.94, 0.44, 0.14),
        root_rgb=(0.56, 0.16, 0.04),
        seed=101,
        size=128,
    )
    cream_alb, _ = _make_fur_textures(
        base_rgb=(0.97, 0.92, 0.85),
        tip_rgb=(1.0, 0.97, 0.92),
        root_rgb=(0.84, 0.76, 0.67),
        seed=202,
        size=128,
    )
    dark_alb, _ = _make_fur_textures(
        base_rgb=(0.18, 0.10, 0.075),
        tip_rgb=(0.27, 0.15, 0.105),
        root_rgb=(0.10, 0.055, 0.04),
        seed=303,
        size=128,
    )
    eye_alb = _make_eye_texture(128)

    t_russet_alb = add_png_texture(russet_alb, "FurRussetAlbedo")
    t_cream_alb = add_png_texture(cream_alb, "FurCreamAlbedo")
    t_dark_alb = add_png_texture(dark_alb, "FurDarkAlbedo")
    t_fur_norm = add_png_texture(fur_norm, "FurNormal")
    t_eye_alb = add_png_texture(eye_alb, "EyeIrisAlbedo")

    materials = [
        # 0: FurRusset
        {
            "name": "FurRusset",
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": t_russet_alb},
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.86,
            },
            "normalTexture": {"index": t_fur_norm, "scale": 0.55},
        },
        # 1: FurCream
        {
            "name": "FurCream",
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": t_cream_alb},
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.88,
            },
            "normalTexture": {"index": t_fur_norm, "scale": 0.45},
        },
        # 2: FurDark
        {
            "name": "FurDark",
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": t_dark_alb},
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.82,
            },
            "normalTexture": {"index": t_fur_norm, "scale": 0.5},
        },
        # 3: EyeGloss (amber iris + pupil + glossy cornea)
        {
            "name": "EyeGloss",
            "pbrMetallicRoughness": {
                "baseColorTexture": {"index": t_eye_alb},
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 0.06,
                "roughnessFactor": 0.04,
            },
        },
        # 4: EyeHighlight
        {
            "name": "EyeHighlight",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.05,
            },
            "emissiveFactor": [0.85, 0.85, 0.90],
        },
        # 5: CollarAccent
        {
            "name": "CollarAccent",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.06, 0.72, 0.86, 1.0],
                "metallicFactor": 0.42,
                "roughnessFactor": 0.24,
            },
            "emissiveFactor": [0.04, 0.24, 0.30],
        },
        # 6: NoseLeather
        {
            "name": "NoseLeather",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.11, 0.065, 0.06, 1.0],
                "metallicFactor": 0.04,
                "roughnessFactor": 0.26,
            },
        },
    ]

    meshes: List[dict] = []

    def add_mesh_data(
        name: str,
        pos: List[float],
        norm: List[float],
        uv: List[float],
        col: List[float],
        idx: List[int],
        mat_idx: int,
    ) -> int:
        meshes.append(
            {
                "name": name,
                "primitives": [
                    {
                        "attributes": {
                            "POSITION": add_vec3_accessor(pos, 34962),
                            "NORMAL": add_vec3_accessor(norm, 34962),
                            "TEXCOORD_0": add_vec2_accessor(uv, 34962),
                            "COLOR_0": add_vec4_accessor(col, 34962),
                        },
                        "indices": add_index_accessor(idx),
                        "material": mat_idx,
                    }
                ],
            }
        )
        return len(meshes) - 1

    # -----------------------------------------------------------------------
    # Sculpted Pixar-style anatomical meshes
    # -----------------------------------------------------------------------

    # Pelvis: cozy pear-shaped lower body
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.245, 0.21, 0.225, 22, 28,
        deform=lambda x, y, z, th, ph: (
            x * (1.0 - 0.12 * (y / 0.21)),
            y,
            z * (1.04 if z < 0 else 0.96),
        ),
        color_fn=lambda x, y, z: (0.88, 0.85, 0.84) if y < -0.06 else (1.0, 0.98, 0.96),
    )
    m_pelvis = add_mesh_data("PelvisMesh", p, n, uv, col, idx, 0)

    # Torso: warm russet pear-shaped chest & shoulders (NO flat dark chest!)
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.265, 0.285, 0.24, 26, 32,
        deform=lambda x, y, z, th, ph: (
            x * (1.08 - 0.24 * max(-0.5, y / 0.285)),
            y,
            z * (1.05 - 0.12 * max(0.0, y / 0.285)) + (0.015 if z > 0 and y > 0 else 0.0),
        ),
        # Warm golden-orange chest glow + soft darker lower-side shading
        color_fn=lambda x, y, z: (
            1.0 + (0.08 if z > 0.05 and y > 0.0 else 0.0),
            0.96 + (0.12 if z > 0.05 and y > 0.02 else -0.08 * max(0.0, -y / 0.28)),
            0.94 + (0.10 if z > 0.05 and y > 0.02 else -0.06 * max(0.0, -y / 0.28)),
        ),
    )
    m_torso = add_mesh_data("TorsoMesh", p, n, uv, col, idx, 0)

    # Belly: compact, softly contoured lower-belly fur patch (replaces huge flat shield)
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.135, 0.145, 0.085, 18, 24,
        deform=lambda x, y, z, th, ph: (
            x * (0.85 + 0.15 * math.cos(y / 0.145 * 1.2)),
            y,
            z * (0.92 if z > 0 else 0.6),
        ),
        color_fn=lambda x, y, z: (0.95, 0.88, 0.84),
    )
    m_belly = add_mesh_data("BellyMesh", p, n, uv, col, idx, 2)

    # Collar: sleek cyan-teal collar band
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.185, 0.032, 0.175, 14, 28,
        deform=lambda x, y, z, th, ph: (x, y * (1.0 - 0.15 * (z / 0.175)), z),
        uv_scale=(1.0, 1.0),
    )
    m_collar = add_mesh_data("CollarMesh", p, n, uv, col, idx, 5)

    # Head: broad, expressive heart-cheeked Pixar red panda cranium
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.31, 0.265, 0.275, 30, 40,
        deform=lambda x, y, z, th, ph: (
            x * (1.06 if y < 0.0 else 0.94 - 0.08 * (y / 0.265)) + (0.012 * math.sin(ph * 6.0) * math.sin(th) if abs(x) > 0.22 else 0.0),
            y * (1.02 if y > 0 else 0.94),
            z * (0.96 if z > 0.15 else 1.02) - (0.018 * math.exp(-((abs(x) - 0.115) ** 2 + (y - 0.035) ** 2) / 0.004) if z > 0.14 else 0.0),
        ),
        color_fn=lambda x, y, z: (
            1.02 if y > 0.08 else 0.98,
            0.98 + (0.06 if y > 0.1 else 0.0),
            0.95,
        ),
        uv_scale=(2.2, 2.2),
    )
    m_head = add_mesh_data("HeadMesh", p, n, uv, col, idx, 0)

    # Muzzle: sculpted rounded cream snout
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.135, 0.095, 0.125, 20, 28,
        deform=lambda x, y, z, th, ph: (
            x * (0.86 if z > 0.04 else 1.04),
            y * (0.94 if y > 0 else 1.02) + (0.01 * math.cos(x * 18.0) if y < 0 and z > 0.05 else 0.0),
            z * (1.06 if z > 0 else 0.8),
        ),
    )
    m_muzzle = add_mesh_data("MuzzleMesh", p, n, uv, col, idx, 1)

    # Jaw: cute rounded cream chin
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.095, 0.048, 0.09, 14, 20,
        deform=lambda x, y, z, th, ph: (x * (0.88 if z > 0 else 1.0), y, z),
    )
    m_jaw = add_mesh_data("JawMesh", p, n, uv, col, idx, 1)

    # Nose: cute rounded-triangle button nose
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.044, 0.032, 0.038, 16, 22,
        deform=lambda x, y, z, th, ph: (
            x * (1.12 if y > 0 else 0.78),
            y * (0.92 if y > 0 else 1.08),
            z * (1.08 if z > 0 else 0.85),
        ),
        uv_scale=(1.0, 1.0),
    )
    m_nose = add_mesh_data("NoseMesh", p, n, uv, col, idx, 6)

    # Cheek tufts: swept-outward fluffy cream cheek ruffs
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.135, 0.092, 0.088, 18, 24,
        deform=lambda x, y, z, th, ph: (
            x * (1.12 if abs(x) > 0.06 else 0.96) + (0.014 * math.sin(y * 32.0) if abs(x) > 0.08 else 0.0),
            y * (0.92 - 0.15 * abs(x) / 0.135),
            z * 0.95,
        ),
    )
    m_cheek = add_mesh_data("CheekMesh", p, n, uv, col, idx, 1)

    # Eyebrow puffs: soft expressive cream cushions
    p, n, uv, col, idx = _make_sculpted_mesh(0.058, 0.030, 0.036, 14, 18)
    m_brow = add_mesh_data("BrowMesh", p, n, uv, col, idx, 1)

    # Tear stripes: subtle curved teardrop markings tucked into cheek contour
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.022, 0.056, 0.020, 16, 20,
        deform=lambda x, y, z, th, ph: (
            x * (1.10 - 0.35 * (y / 0.056)),
            y,
            z + 0.010 * (1.0 - (y / 0.056) ** 2),
        ),
    )
    m_stripe = add_mesh_data("TearStripeMesh", p, n, uv, col, idx, 2)

    # Expressive Pixar eyes with amber iris + glossy cornea
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.054, 0.058, 0.046, 22, 28,
        planar_front_uv=True,
    )
    m_eye = add_mesh_data("EyeMesh", p, n, uv, col, idx, 3)

    # Specular catchlight glint
    p, n, uv, col, idx = _make_sculpted_mesh(0.014, 0.016, 0.010, 10, 14)
    m_eye_glint = add_mesh_data("EyeGlintMesh", p, n, uv, col, idx, 4)

    # Curved upper-eyelid hood
    p, n, uv, col, idx = _make_hood_eyelid(0.057, 0.059, 0.048)
    m_eyelid = add_mesh_data("EyelidMesh", p, n, uv, col, idx, 0)

    # Sculpted rounded-triangular ears
    p, n, uv, col, idx = _make_rounded_ear(0.115, 0.195, 0.068, is_inner=False)
    m_ear_outer = add_mesh_data("EarOuterMesh", p, n, uv, col, idx, 0)

    p, n, uv, col, idx = _make_rounded_ear(0.078, 0.145, 0.042, is_inner=True)
    m_ear_inner = add_mesh_data("EarInnerMesh", p, n, uv, col, idx, 1)

    # Tapered russet-to-dark arms
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.082, 0.165, 0.082, 18, 22,
        deform=lambda x, y, z, th, ph: (
            x * (1.08 if y > 0 else 0.86),
            y,
            z * (1.06 if y > 0 else 0.88),
        ),
        color_fn=lambda x, y, z: (0.45, 0.36, 0.34) if y < -0.06 else (1.0, 0.98, 0.96),
    )
    m_arm = add_mesh_data("ArmMesh", p, n, uv, col, idx, 0)

    # Rounded mitten paw with subtle toe pads
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.076, 0.105, 0.084, 18, 24,
        deform=lambda x, y, z, th, ph: (
            x * (0.94 + 0.08 * math.cos(ph * 4.0) * max(0.0, -y / 0.105)),
            y,
            z * (1.08 if z > 0 else 0.92),
        ),
    )
    m_paw = add_mesh_data("PawMesh", p, n, uv, col, idx, 2)

    # Chubby hind legs
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.105, 0.15, 0.105, 18, 22,
        deform=lambda x, y, z, th, ph: (x * (1.08 if y > 0 else 0.88), y, z * (1.08 if y > 0 else 0.9)),
    )
    m_leg = add_mesh_data("LegMesh", p, n, uv, col, idx, 2)

    # Plush flat-bottomed feet with subtle toe lobes
    p, n, uv, col, idx = _make_sculpted_mesh(
        0.092, 0.058, 0.135, 18, 24,
        deform=lambda x, y, z, th, ph: (
            x * (1.06 + 0.06 * math.cos(ph * 4.0) * max(0.0, z / 0.135)),
            max(-0.048, y),
            z,
        ),
    )
    m_foot = add_mesh_data("FootMesh", p, n, uv, col, idx, 2)

    # Lush, fluffy, softly fur-modulated tail segments
    def make_tail_seg(rx: float, ry: float, rz: float, mat_idx: int, name: str) -> int:
        p, n, uv, col, idx = _make_sculpted_mesh(
            rx, ry, rz, 20, 26,
            deform=lambda x, y, z, th, ph: (
                x * (1.0 + 0.05 * math.sin(ph * 7.0) * math.sin(th)),
                y * (1.0 + 0.05 * math.cos(ph * 7.0) * math.sin(th)),
                z,
            ),
            uv_scale=(2.0, 1.5),
        )
        return add_mesh_data(name, p, n, uv, col, idx, mat_idx)

    m_tail_o = make_tail_seg(0.148, 0.148, 0.195, 0, "TailOrangeMesh")
    m_tail_d = make_tail_seg(0.142, 0.142, 0.185, 2, "TailDarkMesh")
    m_tail_tip = make_tail_seg(0.115, 0.115, 0.18, 2, "TailTipMesh")

    # -----------------------------------------------------------------------
    # Preserved Node Hierarchy (exact node names for all 15 animation clips)
    # -----------------------------------------------------------------------
    nodes: List[dict] = []
    node_idx: Dict[str, int] = {}

    def add_node(
        name: str,
        *,
        mesh: int | None = None,
        translation: List[float] | None = None,
        rotation: List[float] | None = None,
        scale: List[float] | None = None,
        children: List[int] | None = None,
    ) -> int:
        d: dict = {"name": name}
        if mesh is not None:
            d["mesh"] = mesh
        if translation is not None:
            d["translation"] = translation
        if rotation is not None:
            d["rotation"] = rotation
        if scale is not None:
            d["scale"] = scale
        if children:
            d["children"] = children
        idx = len(nodes)
        nodes.append(d)
        node_idx[name] = idx
        return idx

    glint_l = add_node("EyeGlintL", mesh=m_eye_glint, translation=[-0.015, 0.020, 0.041])
    glint_r = add_node("EyeGlintR", mesh=m_eye_glint, translation=[-0.015, 0.020, 0.041])
    eye_l = add_node("EyeL", mesh=m_eye, translation=[-0.112, 0.032, 0.228], children=[glint_l])
    eye_r = add_node("EyeR", mesh=m_eye, translation=[0.112, 0.032, 0.228], children=[glint_r])
    eyelid_l = add_node("EyelidL", mesh=m_eyelid, translation=[-0.112, 0.042, 0.226], scale=[1.02, 0.04, 1.02])
    eyelid_r = add_node("EyelidR", mesh=m_eyelid, translation=[0.112, 0.042, 0.226], scale=[1.02, 0.04, 1.02])

    nose = add_node("Nose", mesh=m_nose, translation=[0.0, 0.024, 0.118])
    muzzle = add_node("Muzzle", mesh=m_muzzle, translation=[0.0, -0.058, 0.215], children=[nose])
    jaw = add_node("Jaw", mesh=m_jaw, translation=[0.0, -0.112, 0.195])
    cheek_l = add_node("CheekL", mesh=m_cheek, translation=[-0.182, -0.062, 0.145], rotation=_quat_from_euler(0.0, -0.25, 0.14))
    cheek_r = add_node("CheekR", mesh=m_cheek, translation=[0.182, -0.062, 0.145], rotation=_quat_from_euler(0.0, 0.25, -0.14))
    brow_l = add_node("BrowL", mesh=m_brow, translation=[-0.110, 0.112, 0.222], rotation=_quat_from_euler(-0.15, -0.18, 0.16))
    brow_r = add_node("BrowR", mesh=m_brow, translation=[0.110, 0.112, 0.222], rotation=_quat_from_euler(-0.15, 0.18, -0.16))
    stripe_l = add_node("TearStripeL", mesh=m_stripe, translation=[-0.106, -0.042, 0.220], rotation=_quat_from_euler(0.18, -0.24, -0.18))
    stripe_r = add_node("TearStripeR", mesh=m_stripe, translation=[0.106, -0.042, 0.220], rotation=_quat_from_euler(0.18, 0.24, 0.18))

    ear_in_l = add_node("EarInnerL", mesh=m_ear_inner, translation=[0.0, 0.015, 0.022])
    ear_in_r = add_node("EarInnerR", mesh=m_ear_inner, translation=[0.0, 0.015, 0.022])
    ear_l = add_node("EarL", mesh=m_ear_outer, translation=[-0.215, 0.175, 0.015], rotation=_quat_from_euler(0.12, 0.15, 0.44), children=[ear_in_l])
    ear_r = add_node("EarR", mesh=m_ear_outer, translation=[0.215, 0.175, 0.015], rotation=_quat_from_euler(0.12, -0.15, -0.44), children=[ear_in_r])

    head = add_node(
        "Head",
        mesh=m_head,
        translation=[0.0, 0.34, 0.03],
        children=[eye_l, eye_r, eyelid_l, eyelid_r, muzzle, jaw, cheek_l, cheek_r, brow_l, brow_r, stripe_l, stripe_r, ear_l, ear_r],
    )
    collar = add_node("Collar", mesh=m_collar, translation=[0.0, 0.205, 0.032])

    paw_l = add_node("PawL", mesh=m_paw, translation=[0.0, -0.165, 0.028])
    paw_r = add_node("PawR", mesh=m_paw, translation=[0.0, -0.165, 0.028])
    arm_l = add_node("ArmL", mesh=m_arm, translation=[-0.265, 0.115, 0.02], rotation=_quat_from_euler(-0.10, 0.0, -0.18), children=[paw_l])
    arm_r = add_node("ArmR", mesh=m_arm, translation=[0.265, 0.115, 0.02], rotation=_quat_from_euler(-0.10, 0.0, 0.18), children=[paw_r])

    # Compact lower belly patch instead of oversized dark chest
    belly = add_node("Belly", mesh=m_belly, translation=[0.0, -0.125, 0.155])
    torso = add_node("Torso", mesh=m_torso, translation=[0.0, 0.24, 0.0], children=[belly, collar, head, arm_l, arm_r])

    foot_l = add_node("FootL", mesh=m_foot, translation=[0.0, -0.145, 0.048])
    foot_r = add_node("FootR", mesh=m_foot, translation=[0.0, -0.145, 0.048])
    leg_l = add_node("LegL", mesh=m_leg, translation=[-0.155, -0.12, 0.02], children=[foot_l])
    leg_r = add_node("LegR", mesh=m_leg, translation=[0.155, -0.12, 0.02], children=[foot_r])

    # Lush ringed tail curving visibly out to the right side
    tail4 = add_node("TailSeg4", mesh=m_tail_tip, translation=[0.06, 0.055, -0.175])
    tail3 = add_node("TailSeg3", mesh=m_tail_o, translation=[0.05, 0.045, -0.19], children=[tail4])
    tail2 = add_node("TailSeg2", mesh=m_tail_d, translation=[0.04, 0.030, -0.195], children=[tail3])
    tail1 = add_node("TailSeg1", mesh=m_tail_o, translation=[0.03, 0.015, -0.19], children=[tail2])
    tail_base = add_node("TailBase", mesh=m_tail_d, translation=[0.17, -0.05, -0.16], rotation=_quat_from_euler(0.20, 0.98, 0.12), children=[tail1])

    pelvis = add_node("Pelvis", mesh=m_pelvis, translation=[0.0, 0.34, 0.0], children=[torso, leg_l, leg_r, tail_base])
    root = add_node("Root", translation=[0.0, 0.0, 0.0], children=[pelvis])

    # -----------------------------------------------------------------------
    # Preserved 15 Animation Clips
    # -----------------------------------------------------------------------
    animations: List[dict] = []

    def add_anim(name: str, duration: float, tracks: List[Tuple[str, str, List[float], List[List[float]]]]) -> None:
        samplers: List[dict] = []
        channels: List[dict] = []
        for target_node_name, path, times, values in tracks:
            in_acc = add_scalar_accessor(times, with_bounds=True)
            flat = [x for v in values for x in v]
            out_acc = add_vec4_accessor(flat) if path == "rotation" else add_vec3_accessor(flat)
            s_idx = len(samplers)
            samplers.append({"input": in_acc, "interpolation": "LINEAR", "output": out_acc})
            channels.append({"sampler": s_idx, "target": {"node": node_idx[target_node_name], "path": path}})
        animations.append({"name": name, "samplers": samplers, "channels": channels})

    def euler_track(node_name: str, times: List[float], eulers: List[Tuple[float, float, float]]) -> Tuple[str, str, List[float], List[List[float]]]:
        return (node_name, "rotation", times, [_quat_from_euler(rx, ry, rz) for (rx, ry, rz) in eulers])

    # 1. idle_breathing
    add_anim("idle_breathing", 2.8, [
        ("Torso", "scale", [0.0, 1.4, 2.8], [[1.0, 1.0, 1.0], [1.028, 1.02, 1.028], [1.0, 1.0, 1.0]]),
        ("Pelvis", "translation", [0.0, 1.4, 2.8], [[0.0, 0.34, 0.0], [0.0, 0.354, 0.0], [0.0, 0.34, 0.0]]),
        euler_track("Head", [0.0, 1.4, 2.8], [(0.0, 0.0, 0.0), (-0.03, 0.04, 0.0), (0.0, 0.0, 0.0)]),
    ])

    # 2. blinking
    add_anim("blinking", 3.6, [
        ("EyelidL", "scale", [0.0, 3.2, 3.3, 3.4, 3.6], [[1.0, 0.08, 1.0], [1.0, 0.08, 1.0], [1.0, 1.0, 1.0], [1.0, 0.08, 1.0], [1.0, 0.08, 1.0]]),
        ("EyelidR", "scale", [0.0, 3.2, 3.3, 3.4, 3.6], [[1.0, 0.08, 1.0], [1.0, 0.08, 1.0], [1.0, 1.0, 1.0], [1.0, 0.08, 1.0], [1.0, 0.08, 1.0]]),
    ])

    # 3. tail_movement
    add_anim("tail_movement", 2.4, [
        euler_track("TailBase", [0.0, 0.6, 1.2, 1.8, 2.4], [(0.20, 0.98, 0.12), (0.24, 1.15, 0.12), (0.20, 0.98, 0.12), (0.24, 0.80, 0.12), (0.20, 0.98, 0.12)]),
        euler_track("TailSeg2", [0.0, 0.6, 1.2, 1.8, 2.4], [(0.0, 0.0, 0.0), (0.05, 0.22, 0.0), (0.0, 0.0, 0.0), (0.05, -0.22, 0.0), (0.0, 0.0, 0.0)]),
    ])

    # 4. listening
    add_anim("listening", 1.6, [
        euler_track("Head", [0.0, 0.8, 1.6], [(0.0, 0.0, 0.0), (-0.08, 0.06, 0.14), (0.0, 0.0, 0.0)]),
        euler_track("EarL", [0.0, 0.8, 1.6], [(0.12, 0.15, 0.44), (-0.10, 0.15, 0.36), (0.12, 0.15, 0.44)]),
        euler_track("EarR", [0.0, 0.8, 1.6], [(0.12, -0.15, -0.44), (-0.10, -0.15, -0.36), (0.12, -0.15, -0.44)]),
    ])

    # 5. head_tilting
    add_anim("head_tilting", 2.0, [
        euler_track("Head", [0.0, 0.7, 1.3, 2.0], [(0.0, 0.0, 0.0), (0.04, 0.12, 0.22), (0.04, -0.12, -0.18), (0.0, 0.0, 0.0)]),
    ])

    # 6. thinking
    add_anim("thinking", 2.2, [
        euler_track("Head", [0.0, 1.1, 2.2], [(0.0, 0.0, 0.0), (-0.14, 0.18, 0.12), (0.0, 0.0, 0.0)]),
        euler_track("ArmR", [0.0, 1.1, 2.2], [(-0.12, 0.0, -0.30), (-0.95, 0.15, 0.35), (-0.12, 0.0, -0.30)]),
    ])

    # 7. speaking
    add_anim("speaking", 0.9, [
        ("Jaw", "translation", [0.0, 0.22, 0.45, 0.68, 0.9], [[0.0, -0.112, 0.195], [0.0, -0.142, 0.195], [0.0, -0.118, 0.195], [0.0, -0.145, 0.195], [0.0, -0.112, 0.195]]),
        euler_track("Head", [0.0, 0.45, 0.9], [(0.0, 0.0, 0.0), (-0.06, 0.05, 0.04), (0.0, 0.0, 0.0)]),
        euler_track("ArmL", [0.0, 0.45, 0.9], [(-0.12, 0.0, 0.30), (-0.35, 0.0, 0.38), (-0.12, 0.0, 0.30)]),
    ])

    # 8. walking
    add_anim("walking", 1.0, [
        euler_track("LegL", [0.0, 0.25, 0.5, 0.75, 1.0], [(0.0, 0.0, 0.0), (0.35, 0.0, 0.0), (0.0, 0.0, 0.0), (-0.35, 0.0, 0.0), (0.0, 0.0, 0.0)]),
        euler_track("LegR", [0.0, 0.25, 0.5, 0.75, 1.0], [(0.0, 0.0, 0.0), (-0.35, 0.0, 0.0), (0.0, 0.0, 0.0), (0.35, 0.0, 0.0), (0.0, 0.0, 0.0)]),
        euler_track("ArmL", [0.0, 0.25, 0.5, 0.75, 1.0], [(-0.12, 0.0, 0.30), (-0.36, 0.0, 0.30), (-0.12, 0.0, 0.30), (0.24, 0.0, 0.30), (-0.12, 0.0, 0.30)]),
        euler_track("ArmR", [0.0, 0.25, 0.5, 0.75, 1.0], [(-0.12, 0.0, -0.30), (0.24, 0.0, -0.30), (-0.12, 0.0, -0.30), (-0.36, 0.0, -0.30), (-0.12, 0.0, -0.30)]),
    ])

    # 9. examining_researching
    add_anim("examining_researching", 2.0, [
        euler_track("Head", [0.0, 0.65, 1.35, 2.0], [(0.16, 0.0, 0.0), (0.22, -0.22, 0.0), (0.22, 0.22, 0.0), (0.16, 0.0, 0.0)]),
        euler_track("Torso", [0.0, 1.0, 2.0], [(0.0, 0.0, 0.0), (0.14, 0.0, 0.0), (0.0, 0.0, 0.0)]),
    ])

    # 10. working_gestures
    add_anim("working_gestures", 1.2, [
        euler_track("ArmL", [0.0, 0.3, 0.6, 0.9, 1.2], [(-0.55, 0.0, 0.24), (-0.75, 0.1, 0.28), (-0.55, 0.0, 0.24), (-0.75, -0.1, 0.28), (-0.55, 0.0, 0.24)]),
        euler_track("ArmR", [0.0, 0.3, 0.6, 0.9, 1.2], [(-0.75, 0.0, -0.28), (-0.55, -0.1, -0.24), (-0.75, 0.0, -0.28), (-0.55, 0.1, -0.24), (-0.75, 0.0, -0.28)]),
    ])

    # 11. approval_gesture
    add_anim("approval_gesture", 1.5, [
        euler_track("ArmR", [0.0, 0.5, 1.0, 1.5], [(-0.12, 0.0, -0.30), (-1.1, 0.0, -0.45), (-1.1, 0.0, -0.45), (-0.12, 0.0, -0.30)]),
        euler_track("Head", [0.0, 0.4, 0.8, 1.2, 1.5], [(0.0, 0.0, 0.0), (0.14, 0.0, 0.0), (-0.04, 0.0, 0.0), (0.12, 0.0, 0.0), (0.0, 0.0, 0.0)]),
    ])

    # 12. happy_jumping
    add_anim("happy_jumping", 1.0, [
        ("Pelvis", "translation", [0.0, 0.25, 0.5, 0.75, 1.0], [[0.0, 0.34, 0.0], [0.0, 0.56, 0.0], [0.0, 0.34, 0.0], [0.0, 0.52, 0.0], [0.0, 0.34, 0.0]]),
        euler_track("ArmL", [0.0, 0.25, 0.5, 1.0], [(-0.12, 0.0, 0.30), (-0.8, 0.0, 0.85), (-0.12, 0.0, 0.30), (-0.12, 0.0, 0.30)]),
        euler_track("ArmR", [0.0, 0.25, 0.5, 1.0], [(-0.12, 0.0, -0.30), (-0.8, 0.0, -0.85), (-0.12, 0.0, -0.30), (-0.12, 0.0, -0.30)]),
    ])

    # 13. celebration
    add_anim("celebration", 1.6, [
        ("Pelvis", "translation", [0.0, 0.4, 0.8, 1.2, 1.6], [[0.0, 0.34, 0.0], [0.0, 0.52, 0.0], [0.0, 0.34, 0.0], [0.0, 0.50, 0.0], [0.0, 0.34, 0.0]]),
        euler_track("ArmL", [0.0, 0.4, 0.8, 1.2, 1.6], [(-0.12, 0.0, 0.30), (-1.4, 0.0, 0.9), (-1.0, 0.0, 0.7), (-1.4, 0.0, 0.9), (-0.12, 0.0, 0.30)]),
        euler_track("ArmR", [0.0, 0.4, 0.8, 1.2, 1.6], [(-0.12, 0.0, -0.30), (-1.4, 0.0, -0.9), (-1.0, 0.0, -0.7), (-1.4, 0.0, -0.9), (-0.12, 0.0, -0.30)]),
        euler_track("TailBase", [0.0, 0.4, 0.8, 1.2, 1.6], [(0.22, 0.68, 0.0), (0.35, 0.95, 0.0), (0.35, 0.35, 0.0), (0.35, 0.95, 0.0), (0.22, 0.68, 0.0)]),
    ])

    # 14. concerned_error
    add_anim("concerned_error", 1.8, [
        euler_track("Head", [0.0, 0.45, 0.9, 1.35, 1.8], [(0.0, 0.0, 0.0), (0.16, -0.18, -0.08), (0.16, 0.18, 0.08), (0.16, -0.12, -0.05), (0.0, 0.0, 0.0)]),
        euler_track("EarL", [0.0, 0.9, 1.8], [(0.12, 0.15, 0.44), (0.26, 0.15, 0.74), (0.12, 0.15, 0.44)]),
        euler_track("EarR", [0.0, 0.9, 1.8], [(0.12, -0.15, -0.44), (0.26, -0.15, -0.74), (0.12, -0.15, -0.44)]),
    ])

    # 15. return_to_idle
    add_anim("return_to_idle", 0.6, [
        ("Pelvis", "translation", [0.0, 0.6], [[0.0, 0.34, 0.0], [0.0, 0.34, 0.0]]),
        euler_track("Head", [0.0, 0.6], [(0.0, 0.0, 0.0), (0.0, 0.0, 0.0)]),
    ])

    while len(buf) % 4 != 0:
        buf.append(0)

    gltf = {
        "asset": {"version": "2.0", "generator": "Nova V2.6 Pixar-Stylized RedPanda GLB Generator"},
        "scene": 0,
        "scenes": [{"name": "RedPandaScene", "nodes": [root]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "textures": textures,
        "images": images,
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
        "animations": animations,
        "buffers": [{"byteLength": len(buf)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "

    total_len = 12 + 8 + len(json_bytes) + 8 + len(buf)
    header = struct.pack("<III", 0x46546C67, 2, total_len)
    json_chunk = struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
    bin_chunk = struct.pack("<II", len(buf), 0x004E4942) + bytes(buf)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(header + json_chunk + bin_chunk)


if __name__ == "__main__":
    out = Path(__file__).resolve().parents[2] / "apps" / "frontend" / "public" / "models" / "red_panda.glb"
    build_red_panda_glb(out)
    print(f"Generated {out} ({out.stat().st_size} bytes)")
