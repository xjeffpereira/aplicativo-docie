#!/usr/bin/env bash
set -euo pipefail

DUMP_FILE=""
DB_URL="${DATABASE_URL:-}"
DRY_RUN=0
CONFIRM=0

usage() {
  cat <<'EOF'
Uso: scripts/restore-db.sh <arquivo.dump> [--database-url <url>] [--dry-run] [--confirm]

Opções:
  --dry-run   Valida arquivo, checksum SHA-256 e catálogo do dump sem alterar o banco.
  --confirm   Confirma explicitamente a sobrescrita dos objetos no banco de destino.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --database-url)
      [[ $# -ge 2 ]] || { echo "Erro: --database-url exige um argumento." >&2; exit 1; }
      DB_URL="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --confirm)
      CONFIRM=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "Erro: opção desconhecida '$1'." >&2
      usage >&2
      exit 1
      ;;
    *)
      if [[ -z "$DUMP_FILE" ]]; then
        DUMP_FILE="$1"
        shift
      else
        echo "Erro: argumento extra inesperado '$1'." >&2
        exit 1
      fi
      ;;
  esac
done

if [[ -z "$DUMP_FILE" ]]; then
  echo "Erro: informe o caminho do arquivo .dump." >&2
  usage >&2
  exit 1
fi

if [[ ! -f "$DUMP_FILE" ]]; then
  echo "Erro: arquivo de backup não encontrado: $DUMP_FILE" >&2
  exit 1
fi

command -v pg_restore >/dev/null 2>&1 || { echo "Erro: pg_restore não encontrado." >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "Erro: sha256sum não encontrado." >&2; exit 1; }

SHA_FILE="${DUMP_FILE}.sha256"
if [[ -f "$SHA_FILE" ]]; then
  echo "Verificando integridade SHA-256 ($SHA_FILE)..."
  (
    cd "$(dirname "$DUMP_FILE")"
    sha256sum --check "$(basename "$SHA_FILE")"
  )
else
  echo "Aviso: arquivo de checksum $SHA_FILE não encontrado; validando estrutura do dump via pg_restore --list."
fi

DUMP_CATALOG="$(pg_restore --list "$DUMP_FILE")"
ENTRIES_COUNT="$(printf '%s\n' "$DUMP_CATALOG" | grep -cvE '^(;|$)' || true)"
echo "Arquivo válido: $DUMP_FILE ($ENTRIES_COUNT entradas no catálogo)."

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[DRY-RUN] Validação concluída sem alterações no banco de dados."
  exit 0
fi

if [[ "$CONFIRM" -ne 1 ]]; then
  echo "Restauração bloqueada por segurança: execute com --confirm para aplicar no banco de destino (ou --dry-run para validar)." >&2
  exit 2
fi

if [[ -z "$DB_URL" ]]; then
  echo "Erro: defina DATABASE_URL ou informe --database-url." >&2
  exit 1
fi

echo "Iniciando restauração transacional a partir de $DUMP_FILE..."
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-acl \
  --single-transaction \
  --dbname "$DB_URL" \
  "$DUMP_FILE"

echo "Restauração concluída com sucesso."
