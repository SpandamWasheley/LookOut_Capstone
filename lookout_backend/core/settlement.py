"""Closing a violation record: payment, community service, or a waiver.

A citation (the violation filed AGAINST A PERSON) stays open until an admin
records how it was settled. It is never deleted: settling moves it out of the
person's Open records and into their History, and reopening puts it back.

The proof-of-payment image is a receipt, which is personal data. It is stored
under PROOFS_ROOT, outside MEDIA_ROOT, so nothing serves it publicly -- the
only way to it is views.citation_proof, which is admin-only.
"""
import io
import os
import uuid

from rest_framework import serializers

PROOFS_ROOT = os.environ.get("LOOKOUT_PROOFS_DIR") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "private_evidence", "proofs")

MAX_UPLOAD_BYTES = 12 * 1024 * 1024
MAX_EDGE = 1600


def proof_path(name):
    """Absolute path of a stored proof, or None for a blank or odd name."""
    if not name or os.path.basename(name) != name:
        return None
    return os.path.join(PROOFS_ROOT, name)


def normalize_ticket(value):
    """The number as written on the paper ticket: trimmed, inner runs of
    whitespace collapsed to one space. Blank becomes None, so "no ticket yet"
    is stored as NULL and many records can have none."""
    cleaned = " ".join(str(value or "").split())
    return cleaned or None


def _is_docx(upload):
    """A real .docx is a ZIP holding word/document.xml -- checked by content, not by the
    name it was uploaded under."""
    import zipfile
    try:
        upload.seek(0)
        with zipfile.ZipFile(upload) as z:
            return "word/document.xml" in z.namelist()
    except (zipfile.BadZipFile, OSError):
        return False
    finally:
        upload.seek(0)


def save_report(upload):
    """A report attachment: PDF, Word (.docx), JPG or PNG. Returns (stored name, original
    name, size). Images are checked and shrunk like a receipt; PDF and Word files are
    recognised by their content and stored as they are."""
    if upload.size > MAX_UPLOAD_BYTES:
        raise serializers.ValidationError({"report": "That file is larger than 12 MB."})
    head = upload.read(5)
    upload.seek(0)
    original = os.path.basename(getattr(upload, "name", "") or "report")[:255]
    ext = "pdf" if head == b"%PDF-" else "docx" if head[:2] == b"PK" and _is_docx(upload) else None
    if ext:
        os.makedirs(PROOFS_ROOT, exist_ok=True)
        name = f"{uuid.uuid4().hex}.{ext}"
        with open(os.path.join(PROOFS_ROOT, name), "wb") as fh:
            for chunk in upload.chunks():
                fh.write(chunk)
        return name, original, upload.size
    try:
        name = save_proof(upload, field="report")
    except serializers.ValidationError:
        raise serializers.ValidationError({"report": "Attach a PDF, Word document, JPG or PNG."})
    return name, original, os.path.getsize(os.path.join(PROOFS_ROOT, name))


def save_proof(upload, field="proof"):
    """Validate an uploaded image, shrink it, store it as JPEG; returns its name.

    Decoded with Pillow rather than trusted by extension or content-type, so a
    renamed non-image is refused instead of stored."""
    from PIL import Image, ImageOps, UnidentifiedImageError

    if upload.size > MAX_UPLOAD_BYTES:
        raise serializers.ValidationError({field: "That image is larger than 12 MB."})
    try:
        img = Image.open(upload)
        img.load()
    except (UnidentifiedImageError, OSError, ValueError):
        raise serializers.ValidationError({field: "That file is not a readable image."})
    img = ImageOps.exif_transpose(img).convert("RGB")
    img.thumbnail((MAX_EDGE, MAX_EDGE))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=85)
    os.makedirs(PROOFS_ROOT, exist_ok=True)
    name = f"{uuid.uuid4().hex}.jpg"
    with open(os.path.join(PROOFS_ROOT, name), "wb") as fh:
        fh.write(buf.getvalue())
    return name
