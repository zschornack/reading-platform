#!/usr/bin/env bash
# Runs the database tests on a local, throwaway PostgreSQL database.
# Usage: supabase/tests/run.sh   (needs psql and a local server; uses database rp_test)
set -euo pipefail
cd "$(dirname "$0")/../.."
PSQL=${PSQL:-"sudo -u postgres psql"}
$PSQL -q -c "drop database if exists rp_test" -c "create database rp_test"
$PSQL -q -v ON_ERROR_STOP=1 -d rp_test \
  -f supabase/tests/00_supabase_stubs.sql \
  -f supabase/migrations/0001_schema.sql \
  -f supabase/migrations/0002_functions.sql \
  -f supabase/migrations/0003_security.sql \
  -f supabase/migrations/0004_qa_fixes.sql \
  -f supabase/migrations/0005_invite_only.sql \
  -f supabase/tests/05_legacy_seed.sql \
  -f supabase/tests/10_tests.sql \
  -f supabase/tests/20_regressions.sql \
  -f supabase/tests/30_invite_only.sql \
  -f supabase/migrations/0006_chapters_as_blocks.sql \
  -f supabase/tests/40_chapters.sql \
  -f supabase/migrations/0007_languages.sql \
  -f supabase/migrations/0007_languages.sql \
  -f supabase/tests/50_languages.sql \
  -f supabase/migrations/0008_invite_roles.sql \
  -f supabase/migrations/0008_invite_roles.sql \
  -f supabase/tests/60_invite_roles.sql \
  -f supabase/migrations/0009_long_chapters.sql \
  -f supabase/migrations/0009_long_chapters.sql \
  -f supabase/tests/70_long_chapters.sql \
  -f supabase/migrations/0010_streak_chapters.sql \
  -f supabase/migrations/0010_streak_chapters.sql \
  -f supabase/tests/80_streak.sql \
  -f supabase/migrations/0011_streak_quiz.sql \
  -f supabase/migrations/0011_streak_quiz.sql \
  -f supabase/tests/90_streak_quiz.sql \
  -f supabase/migrations/0012_quiz_places.sql \
  -f supabase/migrations/0012_quiz_places.sql \
  -f supabase/tests/95_quiz_places.sql
