#!/bin/bash
# Saves your Anthropic API key to .env.local in this project, readable by you
# only. The runtime reads that file; nothing is sent anywhere else. Run it
# again to replace the key. Double-click it in Finder or run: npm run key
cd "$(dirname "$0")/.." || exit 1
echo
echo "  Should My Agent Submit This?  API key setup"
echo
echo "  Paste your Anthropic API key once (it starts with sk-ant-), then press Return."
echo "  A star appears for each character so you can see the paste landed."
echo
printf '  > '
KEY=""
while IFS= read -rs -n 1 ch; do
  [[ -z "$ch" ]] && break
  KEY+="$ch"
  printf '*'
done
echo
KEY="${KEY//[[:space:]]/}"
# If the key was pasted more than once, keep the first copy only.
if [[ "$KEY" == *sk-ant-* ]]; then
  REST="${KEY#*sk-ant-}"
  if [[ "$REST" == *sk-ant-* ]]; then
    REST="${REST%%sk-ant-*}"
  fi
  KEY="sk-ant-$REST"
fi
if [[ "$KEY" != sk-ant-* || ${#KEY} -lt 40 ]]; then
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
echo "  Saved. Key of ${#KEY} characters ending in ...${KEY: -4} is in $(pwd)/.env.local"
echo "  You can close this window and go back to the conversation."
echo
read -r -p "  Press Return to close this window. " _
