#!/usr/bin/env bash
# parar.sh: para el receptor de explicar-en-web de esta sesión y borra sus ficheros temporales.
# El Monitor que vigila el log es una herramienta del agente, no un proceso que se pueda matar
# desde aquí: el script imprime su identificador y el agente lo para (ver references/devolver.md).
#
# Imprime líneas CLAVE=valor:
#   STATUS=WEB       sesión en la nube: aquí no había receptor.
#   STATUS=INACTIVE  no había receptor de esta sesión.
#   STATUS=STOPPED   receptor parado y ficheros borrados. Si había un Monitor guardado,
#                    imprime antes MONITOR_ID=<id> para que el agente lo pare.

set -u

# Sin un identificador de sesión de verdad no se comparte estado.
case "${CLAUDE_CODE_SESSION_ID:-}" in
  ""|no-session|*[!a-zA-Z0-9_-]*)
    echo "STATUS=INACTIVE"
    exit 0
    ;;
esac
SID="$CLAUDE_CODE_SESSION_ID"
umask 077
DIR="${XDG_RUNTIME_DIR:-$HOME/.cache}/explicar-en-web"
PIDF=$DIR/$SID.pid
LOGF=$DIR/$SID.log
URLF=$DIR/$SID.url
MIDF=$DIR/$SID.monitor-id

echo "SID=$SID"

if [ -n "${CLAUDE_CODE_REMOTE_SESSION_ID:-}" ]; then
  echo "STATUS=WEB"
  exit 0
fi

if [ ! -f "$PIDF" ]; then
  echo "STATUS=INACTIVE"
  exit 0
fi

# El identificador del Monitor, primero: el agente lo necesita para pararlo.
if [ -s "$MIDF" ]; then
  echo "MONITOR_ID=$(cat "$MIDF")"
fi

# Igual que en escuchar.sh: solo se mata el pid si de verdad es el receptor. Un pidfile viejo
# puede apuntar, tras reiniciar el equipo, a otro programa que ha heredado el número.
es_receptor() {
  case "$1" in ""|*[!0-9]*) return 1 ;; esac
  kill -0 "$1" 2>/dev/null || return 1
  local cmd
  # -ww: sin recortar la línea al ancho del terminal (si no, una ruta larga esconde "server.js").
  # Donde `ps` no admite estas opciones (Git Bash en Windows) no se puede mirar: me fío del pid.
  cmd=$(ps -ww -p "$1" -o command= 2>/dev/null) || return 0
  case "$cmd" in *server.js*) return 0 ;; *) return 1 ;; esac
}

PID=$(cat "$PIDF" 2>/dev/null)
if es_receptor "$PID"; then
  kill "$PID" 2>/dev/null
fi

rm -f "$PIDF" "$LOGF" "$URLF" "$MIDF"

echo "STATUS=STOPPED"
