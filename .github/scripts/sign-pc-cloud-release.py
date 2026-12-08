"""Produce the signed Windows x64 release descriptor consumed by PC Cloud."""
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

component, version, repository, tag, filename = sys.argv[1:]
package = Path(filename)
if component not in {"client", "agent"} or not re.fullmatch(
    r"(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})", version
):
    raise SystemExit("Invalid release component or version")

public_key = base64.b64decode(os.environ["PC_CLOUD_UPDATE_KEY"], validate=True)
if len(public_key) != 32:
    raise SystemExit("PC_CLOUD_UPDATE_KEY must be the 32-byte raw public key in base64")
private_key = base64.b64decode(os.environ["PC_CLOUD_SIGNING_KEY"], validate=True)

with package.open("rb") as source:
    digest = hashlib.file_digest(source, "sha256").hexdigest()
url = f"https://github.com/{repository}/releases/download/{tag}/{package.name}"
message = f"pc-cloud-release-v1\n{component}\nwindows-x64\n{version}\n{url}\n{digest}\n"

with TemporaryDirectory() as working:
    directory = Path(working)
    key_file = directory / "private.pem"
    data_file = directory / "descriptor.txt"
    key_file.write_bytes(private_key)
    data_file.write_bytes(message.encode())
    public_der = subprocess.check_output(
        ["openssl", "pkey", "-in", str(key_file), "-pubout", "-outform", "DER"]
    )
    if public_der != bytes.fromhex("302a300506032b6570032100") + public_key:
        raise SystemExit("Release signing key does not match the key embedded in the build")
    signature = subprocess.check_output(
        ["openssl", "pkeyutl", "-sign", "-rawin", "-inkey", str(key_file), "-in", str(data_file)]
    )

descriptor = {
    component: {
        "version": version,
        "url": url,
        "sha256": digest,
        "signature": base64.b64encode(signature).decode(),
    }
}
package.with_name(f"{component}-release.json").write_text(
    json.dumps(descriptor, indent=2) + "\n", encoding="utf-8"
)
