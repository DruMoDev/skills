#!/usr/bin/env bash
# escuchar.sh: arranca el receptor local de explicar-en-web (scripts/server.js) para esta sesión.
# Después, el agente vigila con Monitor la ruta LOG que imprime y guarda el identificador de ese
# Monitor en MIDF (ver references/devolver.md).
#
# Es idempotente: se puede llamar cada vez que una página necesite devolver algo.
#
# Imprime líneas CLAVE=valor:
#   STATUS=CLIPBOARD        sin identificador de sesión válido: no hay receptor, la página usa el portapapeles.
#   STATUS=WEB              sesión de Claude Code en la nube: el navegador de la persona no llega a este 127.0.0.1.
#   STATUS=ALREADY_RUNNING  ya había un receptor vivo de esta sesión. Imprime URL.
#   STATUS=STARTED          receptor recién arrancado. Imprime URL (además de LOG y MIDF).
#   STATUS=ERROR            no arrancó. ERROR=<motivo> y, debajo, el registro.
#
# Variables que lee: CLAUDE_CODE_SESSION_ID, CLAUDE_CODE_REMOTE_SESSION_ID, XDG_RUNTIME_DIR.

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_JS="$SCRIPT_DIR/server.js"

# Sin un identificador de sesión de verdad no se comparte estado: portapapeles.
case "${CLAUDE_CODE_SESSION_ID:-}" in
  ""|no-session|*[!a-zA-Z0-9_-]*)
    echo "STATUS=CLIPBOARD"
    exit 0
    ;;
esac
SID="$CLAUDE_CODE_SESSION_ID"
# Carpeta privada (0700) y ficheros 0600: el log y la URL llevan el token de la sesión.
umask 077
DIR="${XDG_RUNTIME_DIR:-$HOME/.cache}/explicar-en-web"
mkdir -p "$DIR" && chmod 700 "$DIR"
PIDF=$DIR/$SID.pid
LOGF=$DIR/$SID.log
URLF=$DIR/$SID.url
MIDF=$DIR/$SID.monitor-id

echo "SID=$SID"
echo "LOG=$LOGF"
echo "MIDF=$MIDF"

if [ -n "${CLAUDE_CODE_REMOTE_SESSION_ID:-}" ]; then
  echo "STATUS=WEB"
  exit 0
fi

# ¿El pid es un receptor vivo? Un pidfile viejo puede apuntar a un proceso que ya no existe, a un
# zombi o, tras reiniciar el equipo, a otro programa que ha heredado el número: `kill -0` solo no basta.
es_receptor() {
  case "$1" in ""|*[!0-9]*) return 1 ;; esac
  kill -0 "$1" 2>/dev/null || return 1
  local cmd
  # -ww: sin recortar la línea al ancho del terminal (si no, una ruta larga esconde "server.js").
  # Donde `ps` no admite estas opciones (Git Bash en Windows) no se puede mirar: me fío del pid.
  cmd=$(ps -ww -p "$1" -o command= 2>/dev/null) || return 0
  case "$cmd" in *server.js*) return 0 ;; *) return 1 ;; esac
}

# Idempotencia: el receptor de esta sesión sigue vivo.
OLD=$(cat "$PIDF" 2>/dev/null)
if es_receptor "$OLD"; then
  if [ -s "$URLF" ]; then
    echo "STATUS=ALREADY_RUNNING"
    echo "URL=$(cat "$URLF")"
    exit 0
  fi
  # Vivo pero sin URL (un arranque anterior a medias): se sustituye, no se deja suelto.
  kill "$OLD" 2>/dev/null
fi

# Limpieza de ficheros de sesiones cuyo receptor ya no existe.
for f in "$DIR"/*.pid; do
  [ -f "$f" ] || continue
  [ "$f" = "$PIDF" ] && continue
  if ! es_receptor "$(cat "$f" 2>/dev/null)"; then
    base=${f%.pid}
    rm -f "$base.pid" "$base.log" "$base.url" "$base.monitor-id"
  fi
done

if [ ! -f "$SERVER_JS" ]; then
  echo "STATUS=ERROR"
  echo "ERROR=cannot-find-server-js at $SERVER_JS"
  exit 1
fi

# El receptor elige un puerto libre (HTML_SKILLS_CHANNEL_PORT=0).
rm -f "$PIDF" "$LOGF" "$URLF"  # nunca escribir a través de un enlace plantado
: > "$LOGF"
HTML_SKILLS_CHANNEL_PORT=0 nohup node "$SERVER_JS" > "$LOGF" 2>&1 </dev/null &
PID=$!
echo "$PID" > "$PIDF"

falla() {
  kill "$PID" 2>/dev/null
  rm -f "$PIDF" "$URLF"
  echo "STATUS=ERROR"
  echo "ERROR=$1"
  echo "--- log ---"
  cat "$LOGF"
  exit 1
}

# Espera (hasta 5 s) a que el receptor diga en el log en qué URL escucha. La URL lleva el token
# de la sesión en `?t=`: se guarda entera, porque el receptor rechaza todo envío que no lo traiga.
URL=""
i=0
while [ "$i" -lt 50 ]; do
  URL=$(grep -oE 'listening on http://127\.0\.0\.1:[0-9]+/\?t=[^[:space:]]+' "$LOGF" | tail -1 \
        | sed 's/listening on //')
  [ -n "$URL" ] && break
  kill -0 "$PID" 2>/dev/null || falla receiver-died-on-startup
  sleep 0.1
  i=$((i + 1))
done
[ -n "$URL" ] || falla no-listening-line-in-log
echo "$URL" > "$URLF"

echo "STATUS=STARTED"
echo "URL=$URL"
