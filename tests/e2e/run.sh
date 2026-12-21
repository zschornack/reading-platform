#!/usr/bin/env bash
# End-to-end tests: real database (local PostgreSQL) + real front end in headless Chrome.
# Needs: PostgreSQL 15+ (local, user "postgres" with password "test"), Node 18+,
#        Python 3 with Playwright, and Google Chrome or Chromium.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
cd "$HERE"
PSQL=${PSQL:-"sudo -u postgres psql"}
[ -d node_modules ] || npm install --silent
cp node_modules/@supabase/supabase-js/dist/umd/supabase.js supabase-esm.js
echo 'export const createClient = supabase.createClient;' >> supabase-esm.js
$PSQL -q -c "drop database if exists rp_e2e" -c "create database rp_e2e" >/dev/null
$PSQL -q -v ON_ERROR_STOP=1 -d rp_e2e -f "$ROOT/supabase/tests/00_supabase_stubs.sql" \
  -f "$ROOT/supabase/migrations/0001_schema.sql" -f "$ROOT/supabase/migrations/0002_functions.sql" \
  -f "$ROOT/supabase/migrations/0003_security.sql" -f "$ROOT/supabase/migrations/0004_qa_fixes.sql" -f "$ROOT/supabase/migrations/0005_invite_only.sql" -f "$ROOT/supabase/tests/05_legacy_seed.sql" -f "$ROOT/supabase/migrations/0006_chapters_as_blocks.sql" -f "$ROOT/supabase/migrations/0007_languages.sql" -f "$ROOT/supabase/migrations/0008_invite_roles.sql" -f "$ROOT/supabase/migrations/0009_long_chapters.sql" -f "$ROOT/supabase/migrations/0010_streak_chapters.sql" -f "$ROOT/supabase/migrations/0011_streak_quiz.sql" -f "$ROOT/supabase/migrations/0012_quiz_places.sql" >/dev/null
# (the demo book goes in before 0006 as it was first installed, so the tests
#  also cover carrying it through every later migration)
node server.mjs "$ROOT" > server.log 2>&1 & SERVER=$!
trap 'kill $SERVER' EXIT
sleep 1.5
mkdir -p shots
python3 e2e_student.py
python3 e2e_admin.py
python3 e2e_regressions.py
python3 e2e_structure.py
