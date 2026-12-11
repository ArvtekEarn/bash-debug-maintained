#!/bin/bash
HELLO=world
COMPONENTS=(a b c)
declare -A cfg=([host]=localhost)
greet() {
  local who=$1
  echo "hi $who"
}
greet "$HELLO"
echo "value=$HELLO c=${COMPONENTS[$@]:-none}"
echo done
