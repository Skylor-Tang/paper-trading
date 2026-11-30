#!/bin/bash
# 启动/重启模拟盘服务
fuser -k 8899/tcp 2>/dev/null
sleep 1
cd /workspace/paper-trading
setsid nohup python3.11 -m uvicorn app:app --host 0.0.0.0 --port 8899 > /tmp/pt.log 2>&1 &
sleep 5
curl -s -m 10 http://127.0.0.1:8899/api/health
echo
