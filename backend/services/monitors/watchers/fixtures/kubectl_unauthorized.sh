#!/bin/sh
echo "$@" >> "$FAKE_CALLS"
case " $* " in
  *" get pods "*) cat "$FAKE_PODS" 2>/dev/null || { echo "error: the server doesn't have a resource type \"pods\"" >&2; exit 1; } ;;
  *" logs "*) echo "error: You must be logged in to the server (Unauthorized)" >&2; exit 1 ;;
  *) exit 1 ;;
esac
