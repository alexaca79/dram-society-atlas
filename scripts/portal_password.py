"""Set a server-only password verifier without storing or printing the password."""

import getpass
import hashlib
import hmac
import secrets
import shutil
import subprocess
from pathlib import Path


def main():
    password = getpass.getpass("Portal password (not saved or displayed): ")
    confirmation = getpass.getpass("Confirm password: ")
    if not password or password != confirmation:
        raise ValueError("Passwords must be nonempty and match")
    pepper = secrets.token_hex(32)
    verifier = hmac.new(pepper.encode(), password.encode(), hashlib.sha256).hexdigest()
    runner = shutil.which("npx.cmd") or shutil.which("npx")
    if not runner:
        raise RuntimeError("Install the declared portal dependencies and Node.js first")
    folder = Path(__file__).resolve().parents[1] / "portal"
    for name, value in (("PASSWORD_PEPPER", pepper), ("PASSWORD_VERIFIER", verifier)):
        subprocess.run([runner, "wrangler", "secret", "put", name], input=value + "\n",
                       text=True, cwd=folder, check=True)
    print("Password verifier configured. Previous login sessions are invalidated.")


if __name__ == "__main__":
    main()
