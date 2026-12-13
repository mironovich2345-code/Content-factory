#!/usr/bin/env bash
# CF-AUDIT-02: офлайн-проверка пакета сцен CF-09 против фактического API набора (@cf/kit) компилятором TypeScript.
# Без GPT, без рендера, без сети. Находит несуществующие импорты, неверные значения pose/emotion/type/id, лишние props.
#   bash scripts/cf09-typecheck-package.sh <cf09-scenes-….tgz>
set -Eeuo pipefail
PKG=$(realpath "${1:?укажите пакет cf09-scenes-….tgz}")
ROOT=$(cd "$(dirname "$0")/.." && pwd)
W=$(mktemp -d); trap '[ -n "${KEEP:-}" ] || rm -rf "$W"' EXIT
tar -xzf "$PKG" -C "$W" manifest.json scenes.json
mkdir -p "$W/scenes"
node -e '
const fs=require("fs"),p=require("path");const w=process.argv[1];
for (const s of JSON.parse(fs.readFileSync(p.join(w,"scenes.json"),"utf8"))) fs.writeFileSync(p.join(w,"scenes",s.id+".tsx"), s.component);
' "$W"
KIT=src/gptnative/kit.tsx  # единственный модуль набора (клиентские библиотеки cf-universe/1 используют тот же набор)
cat > "$W/tsconfig.json" <<JSON
{ "compilerOptions": { "target": "ES2022", "module": "ESNext", "moduleResolution": "Bundler", "jsx": "react-jsx", "strict": true,
  "skipLibCheck": true, "noEmit": true, "allowImportingTsExtensions": true, "types": [], "lib": ["ES2023", "DOM"],
  "typeRoots": ["$ROOT/node_modules/@types"],
  "paths": { "@cf/kit": ["$ROOT/$KIT"], "react": ["$ROOT/node_modules/@types/react"], "remotion": ["$ROOT/node_modules/remotion"] } },
  "include": ["$W/scenes/*.tsx"] }
JSON
cd "$ROOT"
if node_modules/.bin/tsc -p "$W/tsconfig.json" --pretty false > "$W/out.txt" 2>&1; then echo "TYPECHECK_OK: $(ls "$W/scenes" | wc -l) сцен"; else
  sed -E "s#^.*(scenes/)#\1#" "$W/out.txt" | grep -v "^ " | head -40 || true; echo "TYPECHECK_FAIL"; exit 1; fi
