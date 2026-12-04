import os
from pathlib import Path

import uvicorn

if __name__ == "__main__":
    if file := os.getenv("READER_ENV_FILE"):
        for line in Path(file).read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                name, value = line.split("=", 1)
                if name in ("READER_SERVICE_TOKEN", "DEEPSEEK_API_KEY"):
                    os.environ.setdefault(name, value.strip().strip('"').strip("'"))
    uvicorn.run(
        "app:app",
        host="127.0.0.1",
        port=int(os.getenv("READER_PORT", "17322")),
        access_log=False,
    )
