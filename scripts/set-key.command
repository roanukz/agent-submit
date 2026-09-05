#!/bin/bash
# Saves your Anthropic API key to .env.local in this project, readable by you
# only. The runtime reads that file; nothing is sent anywhere else. Run it
# again to replace the key. Double-click it in Finder or run: npm run key
cd "$(dirname "$0")/.." || exit 1
echo
echo "  Should My Agent Submit This?  API key setup"
echo
echo "  Paste your Anthropic API key (it starts with sk-ant-) and press Return."
echo "  Nothing appears while you paste. That is on purpose."
echo
read -rs -p "  > " KEY
echo
KEY="${KEY//[[:space:]]/}"
if [[ "$KEY" != sk-ant-* ]]; then
  echo
  echo "  That does not look like an Anthropic key. Nothing was saved."
  echo
  read -r -p "  Press Return to close this window. " _
  exit 1
fi
umask 077
printf 'ANTHROPIC_API_KEY=%s\n' "$KEY" > .env.local
chmod 600 .env.local
echo
echo "  Saved. Key ending in ...${KEY: -4} is in $(pwd)/.env.local"
echo "  You can close this window and go back to the conversation."
echo
read -r -p "  Press Return to close this window. " _
