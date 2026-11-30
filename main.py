"""发布用的启动入口：读取平台注入的 PORT 环境变量。"""
import os

import uvicorn

if __name__ == "__main__":
    uvicorn.run(
        "app:app",
        host="0.0.0.0",
        port=int(os.environ.get("PORT", 8899)),
        log_level="info",
    )
