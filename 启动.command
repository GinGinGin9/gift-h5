#!/bin/bash
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "没找到 Node.js。请先到 https://nodejs.org 下载 LTS 版装一下，再回来双击本文件。"
  echo ""
  read -r -n 1 -p "按任意键关闭窗口..."
  exit 1
fi

node server.js

echo ""
echo "服务已停止。"
read -r -n 1 -p "按任意键关闭窗口..."
