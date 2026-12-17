"""Inspect a local application ZIP without extracting files or contacting the cloud."""

import hashlib
import io
import json
import os
import re
import stat
import sys
import unicodedata
import zipfile

MIB = 1024 * 1024
SENSITIVE = re.compile(
    r"^(?:\.env(?:\..*)?|\.git|\.ssh|\.aliyun|\.aws|\.npmrc|\.netrc|\.ossutilconfig"
    r"|credentials(?:\..*)?|id_rsa|id_ed25519|.*\.(?:key|pem|p12|pfx|jks))$",
    re.I,
)
MARKERS = re.compile(
    rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|LTAI[A-Za-z0-9]{12,}"
    rb"|\bsk-[A-Za-z0-9_.-]{20,}"
    rb"|(?:x-oss-signature|OSSAccessKeyId)=",
    re.I,
)


class Rejected(Exception):
    """Only these messages are safe to display to the caller."""


def read_package(path):
    if not stat.S_ISREG(os.lstat(path).st_mode):
        raise Rejected("请选择普通文件，不能用链接")
    with open(path, "rb") as source:
        data = source.read(64 * MIB + 1)
    if len(data) > 64 * MIB:
        raise Rejected("ZIP 超过 64 MiB")
    return data


def inspect(data):
    files = total = 0
    seen = set()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if len(archive.infolist()) > 4096:
            raise Rejected("ZIP 条目超过 4096 个")
        for index, entry in enumerate(archive.infolist(), start=1):
            name = entry.orig_filename
            label = f"第 {index} 项"
            parts = name.removesuffix("/").split("/")
            if (
                any(s in ("", ".", "..") for s in parts)
                or "\\" in name or ":" in name or not name.isprintable()
            ):
                raise Rejected(label + "路径异常")
            key = unicodedata.normalize("NFC", "/".join(parts)).casefold()
            if key in seen:
                raise Rejected(label + "路径冲突")
            seen.add(key)
            if any(SENSITIVE.fullmatch(s) for s in parts):
                raise Rejected(label + "包含敏感文件名")
            kind = stat.S_IFMT(entry.external_attr >> 16)
            expected = stat.S_IFDIR if entry.is_dir() else stat.S_IFREG
            if kind not in (0, expected) or entry.flag_bits & 1:
                raise Rejected(label + "是链接、特殊文件或加密项")
            if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise Rejected(label + "不是存储或 Deflate 压缩格式")
            if entry.is_dir():
                if entry.file_size:
                    raise Rejected(label + "目录含数据")
                continue
            files += 1
            total += entry.file_size
            if entry.file_size > 32 * MIB or total > 256 * MIB:
                raise Rejected(label + "超过解压大小限制")
            payload = archive.read(entry)
            if len(payload) != entry.file_size:
                raise Rejected(label + "长度不符")
            if MARKERS.search(payload):
                raise Rejected(label + "疑似包含密钥或签名链接")
    if not total:
        raise Rejected("缺少非空的应用文件")
    return {
        "sha256": hashlib.sha256(data).hexdigest(),
        "bytes": len(data),
        "files": files,
        "expanded_bytes": total,
    }


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("用法: python3 -I -B check_release.py /path/to/release.zip")
    try:
        print(json.dumps(inspect(read_package(sys.argv[1]))))
    except Rejected as error:
        sys.exit(str(error))
    except Exception:
        sys.exit("无法读取或验证 ZIP，请检查文件、压缩格式和完整性")
