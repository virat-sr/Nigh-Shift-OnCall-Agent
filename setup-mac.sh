#!/bin/bash
# NightShift On-Call — Mac Setup
# Run this ONCE after unzipping on your Mac.
set -e

echo "=== NightShift Mac Setup ==="

# 1. Prerequisites
command -v node >/dev/null || { echo "❌ Node.js 22+ required. Install: brew install node"; exit 1; }
command -v gh >/dev/null || { echo "❌ GitHub CLI required. Install: brew install gh"; exit 1; }
command -v pnpm >/dev/null || { echo "Installing pnpm..."; npm install -g --ignore-scripts pnpm; }

# 2. gh auth
gh auth status 2>/dev/null || { echo "⚠️  Run: gh auth login"; }

# 3. Clone & build Omega (sibling directory)
OMEGA_DIR="${OMEGA_DIR:-../omega}"
if [[ ! -d "$OMEGA_DIR/packages/core/dist" ]]; then
  echo "Cloning Omega..."
  [[ -d "$OMEGA_DIR" ]] || git clone --depth 1 https://github.com/future-agi/omega.git "$OMEGA_DIR"
  echo "Building Omega..."
  cd "$OMEGA_DIR"
  pnpm install --frozen-lockfile
  pnpm build
  cd -
fi

# 4. Link @omega/core
echo "Linking @omega/core..."
npm install "$(cd "$OMEGA_DIR/packages/core" && pwd)"

# 5. Install deps
npm install --ignore-scripts

# 6. Clone formbricks (if not already)
FORMBRICKS_DIR="${FORMBRICKS_DIR:-../formbricks}"
if [[ ! -d "$FORMBRICKS_DIR" ]]; then
  echo "Cloning Formbricks..."
  git clone --depth 1 https://github.com/formbricks/formbricks.git "$FORMBRICKS_DIR"
fi

# 7. Verify
echo ""
echo "=== Verification ==="
npx --no-install tsc --noEmit && echo "✅ TypeScript: clean" || echo "❌ TypeScript errors"
node --import tsx src/self-test.ts 2>&1 | tail -1
command -v tirion >/dev/null && echo "✅ Tirion found" || echo "⚠️  Tirion not in PATH — update TIRION_BIN in .env"
gh auth status 2>/dev/null && echo "✅ GitHub CLI authenticated" || echo "⚠️  Run: gh auth login"

echo ""
echo "=== TODOs ==="
echo "1. Edit .env — fill in the TODO_ values:"
echo "   SONAR_ORG, SONAR_PROJECT, GITHUB_REPO, TARGET_REPO_PATH"
echo "2. Configure Tirion Vortex:"
echo "   tirion vortex setup --cloud eu --organization <org> --project <project>"
echo "3. Run: npm start"
