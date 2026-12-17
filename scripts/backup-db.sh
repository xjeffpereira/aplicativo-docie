#!/usr/bin/env bash
set -euo pipefail

OUTPUT_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
DB_URL="${DATABASE_URL:-}"
DRY_RUN=0

usage() {
  cat <<'EOF'
Uso: scripts/backup-db.sh [--output-dir <dir>] [--retention-days <dias>] [--database-url <url>] [--dry-run]

Variáveis aceitas:
  DATABASE_URL           String de conexão PostgreSQL (obrigatória fora do --dry-run)
  BACKUP_DIR             Diretório de destino dos dumps (padrão: ./backups)
  BACKUP_RETENTION_DAYS  Dias de retenção de backups antigos (padrão: 14)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --output-dir)
      [[ $# -ge 2 ]] || { echo "Erro: --output-dir exige um argumento." >&2; exit 1; }
      OUTPUT_DIR="$2"
      shift 2
      ;;
    --retention-days)
      [[ $# -ge 2 ]] || { echo "Erro: --retention-days exige um argumento." >&2; exit 1; }
      RETENTION_DAYS="$2"
      shift 2
      ;;
    --database-url)
      [[ $# -ge 2 ]] || { echo "Erro: --database-url exige um argumento." >&2; exit 1; }
      DB_URL="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Erro: opção desconhecida '$1'." >&2
      usage >&2
      exit 1
      ;;
  esac
done

if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]]; then
  echo "Erro: --retention-days deve ser um número inteiro não negativo." >&2
  exit 1
fi

if [[ "$DRY_RUN" -ne 1 && -z "$DB_URL" ]]; then
  echo "Erro: defina DATABASE_URL ou informe --database-url." >&2
  exit 1
fi

command -v pg_dump >/dev/null 2>&1 || { echo "Erro: pg_dump não encontrado." >&2; exit 1; }
command -v pg_restore >/dev/null 2>&1 || { echo "Erro: pg_restore não encontrado." >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { echo "Erro: sha256sum não encontrado." >&2; exit 1; }

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP_FILE="${OUTPUT_DIR%/}/docie_${TIMESTAMP}.dump"
SHA_FILE="${DUMP_FILE}.sha256"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[DRY-RUN] Backup seria gravado em: $DUMP_FILE"
  echo "[DRY-RUN] Checksum SHA-256 seria gravado em: $SHA_FILE"
  echo "[DRY-RUN] Política de retenção: ${RETENTION_DAYS} dias"
  exit 0
fi

mkdir -p "$OUTPUT_DIR"
chmod 700 "$OUTPUT_DIR" 2>/dev/null || true

echo "Gerando dump customizado PostgreSQL em $DUMP_FILE..."
pg_dump \
  --format=custom \
  --no-owner \
  --no-acl \
  --file "$DUMP_FILE" \
  "$DB_URL"

pg_restore --list "$DUMP_FILE" >/dev/null

(
  cd "$(dirname "$DUMP_FILE")"
  sha256sum "$(basename "$DUMP_FILE")" > "$(basename "$SHA_FILE")"
)

if [[ "$RETENTION_DAYS" -gt 0 ]]; then
  find "$OUTPUT_DIR" -maxdepth 1 -type f \( -name 'docie_*.dump' -o -name 'docie_*.dump.sha256' \) -mtime +"$RETENTION_DAYS" -delete
fi

SIZE_BYTES="$(wc -c < "$DUMP_FILE" | tr -d ' ')"
echo "Backup concluído com sucesso: $DUMP_FILE (${SIZE_BYTES} bytes)"
echo "Checksum SHA-256 verificado em: $SHA_FILE"
