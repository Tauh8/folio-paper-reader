#!/usr/bin/env python3
"""Generate a spec-compliant macOS Finder .DS_Store for a styled DMG installer.

Zero external dependencies (stdlib only). Works reliably in both interactive
macOS sessions and headless CI runners without needing Finder AppleEvents/TCC.

Usage:
    python3 write_dmg_dsstore.py <mount-dir> <volume-name> <app-filename>
"""

import os
import plistlib
import struct
import sys
from pathlib import Path

MAC_EPOCH_DELTA = 2082844800  # Seconds between 1904-01-01 and 1970-01-01

# Window geometry & icon layout (must match make_dmg_background.swift: 660x420)
WINDOW_X = 200
WINDOW_Y = 140
CANVAS_W = 660
CANVAS_H = 420
TITLEBAR_H = 28
ICON_SIZE = 112.0
TEXT_SIZE = 13.0
APP_POS = (186, 210)
APPS_POS = (474, 210)


def _alias_tag(tag: int, payload: bytes) -> bytes:
    pad = b"\x00" if (len(payload) % 2 == 1) else b""
    return struct.pack(">hH", tag, len(payload)) + payload + pad


def build_alias_v2(mount_dir: Path, volume_name: str, rel_posix: str) -> bytes:
    """Build a classic macOS Alias v2 record pointing to a file on an HFS+ DMG volume."""
    target = mount_dir / rel_posix
    parent = target.parent

    vol_st = os.stat(mount_dir)
    parent_st = os.stat(parent)
    target_st = os.stat(target)

    vol_birthtime = int(getattr(vol_st, "st_birthtime", vol_st.st_mtime)) + MAC_EPOCH_DELTA
    target_birthtime = int(getattr(target_st, "st_birthtime", target_st.st_mtime)) + MAC_EPOCH_DELTA

    vol_mac = volume_name.encode("mac_roman", errors="replace")[:27]
    target_mac = target.name.encode("mac_roman", errors="replace")[:63]
    parent_mac = parent.name.encode("mac_roman", errors="replace")

    carbon_parts = [volume_name] + list(Path(rel_posix).parts)
    carbon_path = ":".join(carbon_parts).encode("mac_roman", errors="replace")

    # Build tagged extras
    extras = bytearray()
    extras += _alias_tag(0, parent_mac)  # TAG_CARBON_FOLDER_NAME
    extras += _alias_tag(1, struct.pack(">I", parent_st.st_ino))  # TAG_CNID_PATH
    extras += _alias_tag(2, carbon_path)  # TAG_CARBON_PATH

    target_u16 = target.name.encode("utf-16-be")
    extras += _alias_tag(14, struct.pack(">H", len(target.name)) + target_u16)  # TAG_UNICODE_FILENAME

    vol_u16 = volume_name.encode("utf-16-be")
    extras += _alias_tag(15, struct.pack(">H", len(volume_name)) + vol_u16)  # TAG_UNICODE_VOLUME_NAME

    extras += _alias_tag(18, rel_posix.lstrip("/").encode("utf-8"))  # TAG_POSIX_PATH
    extras += _alias_tag(19, str(mount_dir).encode("utf-8"))  # TAG_POSIX_PATH_TO_MOUNTPOINT
    extras += struct.pack(">hH", -1, 0)  # TAG_END

    total_len = 150 + len(extras)

    header = struct.pack(
        ">4sHHHB27sI2sHIB63sII4s4shhIH10s",
        b"\x00\x00\x00\x00",  # appinfo
        total_len,  # recsize
        2,  # version = 2
        0,  # kind = 0 (file)
        len(vol_mac),
        vol_mac.ljust(27, b"\x00"),
        vol_birthtime & 0xFFFFFFFF,
        b"H+",  # HFS+ filesystem signature
        5,  # disk_type = ejectable / disk image
        parent_st.st_ino & 0xFFFFFFFF,
        len(target_mac),
        target_mac.ljust(63, b"\x00"),
        target_st.st_ino & 0xFFFFFFFF,
        target_birthtime & 0xFFFFFFFF,
        b"\x00\x00\x00\x00",  # creator code
        b"\x00\x00\x00\x00",  # type code
        -1,  # nlvl_from
        -1,  # nlvl_to
        0x00000D02,  # volume attributes
        0,  # vol_fsid
        b"\x00" * 10,  # reserved
    )
    assert len(header) == 150
    return header + bytes(extras)


def encode_dsstore_record(filename: str, code: bytes, dtype: bytes, value: bytes) -> bytes:
    name_u16 = filename.encode("utf-16-be")
    out = struct.pack(">I", len(filename)) + name_u16 + code + dtype
    if dtype == b"blob":
        out += struct.pack(">I", len(value)) + value
    elif dtype in (b"type", b"long"):
        assert len(value) == 4
        out += value
    elif dtype == b"bool":
        assert len(value) == 1
        out += value
    else:
        raise ValueError(f"Unsupported DS_Store type: {dtype!r}")
    return out


def build_dsstore_bytes(records: list[tuple[str, bytes, bytes, bytes]]) -> bytes:
    """Pack records into a valid Apple Buddy-Allocator + DSDB B-tree .DS_Store."""
    # Sort strictly by (case-insensitive filename, 4-byte code) as required by Finder
    sorted_records = sorted(records, key=lambda r: (r[0].lower(), r[1]))

    leaf_body = bytearray(struct.pack(">II", 0, len(sorted_records)))
    for filename, code, dtype, value in sorted_records:
        leaf_body += encode_dsstore_record(filename, code, dtype, value)

    if len(leaf_body) > 0x1000:
        raise RuntimeError(f"B-tree leaf overflow ({len(leaf_body)} > 4096 bytes)")

    # Buddy address space: 0x0000 .. 0x4000 (16,384 bytes)
    #   [0x0000, 0x0020): Buddy header (reserved)
    #   Block 1 (DSDB):   [0x1000, 0x1040) size 2^6  -> addr 0x1006
    #   Block 0 (Root):   [0x2000, 0x2800) size 2^11 -> addr 0x200B
    #   Block 2 (Leaf):   [0x3000, 0x4000) size 2^12 -> addr 0x300C
    buf = bytearray(0x4000)

    # Buddy header at buddy offset 0x0000
    root_offset = 0x2000
    root_size = 0x0800
    struct.pack_into(">4sIII16s", buf, 0, b"Bud1", root_offset, root_size, root_offset, b"\x00" * 16)

    # Block 1: DSDB superblock at buddy offset 0x1000
    struct.pack_into(">IIIII", buf, 0x1000, 2, 0, len(sorted_records), 1, 0x1000)

    # Block 2: B-tree leaf node at buddy offset 0x3000
    buf[0x3000 : 0x3000 + len(leaf_body)] = leaf_body

    # Block 0: Allocator root block at buddy offset 0x2000
    root_block = bytearray()
    root_block += struct.pack(">II", 3, 0)  # 3 allocated blocks
    offsets = [0x2000 | 11, 0x1000 | 6, 0x3000 | 12]
    offsets += [0] * (256 - len(offsets))
    for off in offsets:
        root_block += struct.pack(">I", off)

    # Table of contents: 1 entry ("DSDB" -> block 1)
    root_block += struct.pack(">IB4sI", 1, 4, b"DSDB", 1)

    # 32 free lists (2^0 .. 2^31) partitioning all remaining space in [0x0000, 0x4000)
    free_lists: dict[int, list[int]] = {
        5: [0x0020],
        6: [0x0040, 0x1040],
        7: [0x0080, 0x1080],
        8: [0x0100, 0x1100],
        9: [0x0200, 0x1200],
        10: [0x0400, 0x1400],
        11: [0x0800, 0x1800, 0x2800],
    }
    for power in range(32):
        entries = free_lists.get(power, [])
        root_block += struct.pack(">I", len(entries))
        for entry in entries:
            root_block += struct.pack(">I", entry)

    assert len(root_block) <= root_size
    buf[root_offset : root_offset + len(root_block)] = root_block

    # Prefix with 4-byte alignment header (0x00000001)
    return struct.pack(">I", 1) + bytes(buf)


def main() -> int:
    if len(sys.argv) < 4:
        print(f"Usage: {sys.argv[0]} <mount-dir> <volume-name> <app-filename>", file=sys.stderr)
        return 1

    mount_dir = Path(sys.argv[1]).resolve()
    volume_name = sys.argv[2]
    app_filename = sys.argv[3]
    bg_rel = ".background/background.tiff"

    if not (mount_dir / bg_rel).is_file():
        print(f"FAIL: missing background image: {mount_dir / bg_rel}", file=sys.stderr)
        return 1

    alias_bytes = build_alias_v2(mount_dir, volume_name, bg_rel)

    bwsp_plist = plistlib.dumps(
        {
            "ContainerShowSidebar": False,
            "ShowPathbar": False,
            "ShowSidebar": False,
            "ShowStatusBar": False,
            "ShowTabView": False,
            "ShowToolbar": False,
            "SidebarWidth": 0,
            "WindowBounds": f"{{{{{WINDOW_X}, {WINDOW_Y}}}, {{{CANVAS_W}, {CANVAS_H + TITLEBAR_H}}}}}",
        },
        fmt=plistlib.FMT_BINARY,
    )

    icvp_plist = plistlib.dumps(
        {
            "arrangeBy": "none",
            "backgroundColorBlue": 1.0,
            "backgroundColorGreen": 1.0,
            "backgroundColorRed": 1.0,
            "backgroundImageAlias": alias_bytes,
            "backgroundType": 2,
            "gridOffsetX": 0.0,
            "gridOffsetY": 0.0,
            "gridSpacing": 100.0,
            "iconSize": ICON_SIZE,
            "labelOnBottom": True,
            "showIconPreview": True,
            "showItemInfo": False,
            "textSize": TEXT_SIZE,
            "viewOptionsVersion": 1,
        },
        fmt=plistlib.FMT_BINARY,
    )

    bkgd_blob = b"PctB" + struct.pack(">I", len(alias_bytes)) + b"\x00\x00\x00\x00"

    records = [
        (".", b"BKGD", b"blob", bkgd_blob),
        (".", b"bwsp", b"blob", bwsp_plist),
        (".", b"icvp", b"blob", icvp_plist),
        (".", b"pict", b"blob", alias_bytes),
        (".", b"vstl", b"type", b"icnv"),
        (app_filename, b"Iloc", b"blob", struct.pack(">IIHHHH", APP_POS[0], APP_POS[1], 0xFFFF, 0xFFFF, 0xFFFF, 0)),
        ("Applications", b"Iloc", b"blob", struct.pack(">IIHHHH", APPS_POS[0], APPS_POS[1], 0xFFFF, 0xFFFF, 0xFFFF, 0)),
    ]

    dsstore_bytes = build_dsstore_bytes(records)
    dsstore_path = mount_dir / ".DS_Store"
    dsstore_path.write_bytes(dsstore_bytes)
    print(f"    Wrote deterministic .DS_Store ({len(dsstore_bytes)} bytes, alias {len(alias_bytes)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
