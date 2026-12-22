#!/bin/bash
# NightShift On-Call — One-time setup script
# Run this ONCE after cloning.

set -e

echo "=== NightShift Setup ==="

# 1. Check prerequisites
echo "Checking prerequisites..."
command -v node >/dev/null 2>&1 || { echo "ERROR: Node.js required (22.18+)"; exit 1; }
command -v pnpm >/dev/null 2>&1 || { echo "Installing pnpm..."; npm install -g --ignore-scripts pnpm; }
command -v gh >/dev/null 2>&1 || { echo "ERROR: GitHub CLI (gh) required"; exit 1; }

NODE_VERSION=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
if [[ "$NODE_VERSION" -lt 22 ]]; then
  echo "ERROR: Node.js 22+ required, got v$NODE_VERSION"
  exit 1
fi

# 2. Clone and build Omega (if not already done)
OMEGA_DIR="${OMEGA_DIR:-../omega}"
if [[ ! -d "$OMEGA_DIR" ]]; then
  echo "Cloning Omega..."
  git clone https://github.com/future-agi/omega.git "$OMEGA_DIR"
fi

echo "Building Omega..."
cd "$OMEGA_DIR"
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
cd -

# 3. Link @omega/core into this project
echo "Linking @omega/core..."
OMEGA_CORE_PATH=$(realpath "$OMEGA_DIR/packages/core")
npm install "$OMEGA_CORE_PATH"

# 4. Install our dependencies
echo "Installing project dependencies..."
npm install --ignore-scripts

# 5. Verify Omega import works
echo "Verifying Omega integration..."
node --import tsx -e "import { tool } from '@omega/core'; console.log('✅ @omega/core imported successfully');" 2>/dev/null && echo "Omega OK" || echo "⚠️ Omega import failed — check the link"

# 6. Check Tirion
if command -v tirion >/dev/null 2>&1; then
  echo "✅ Tirion found: $(tirion --version 2>/dev/null || echo 'version unknown')"
else
  echo "⚠️ Tirion not found in PATH. Install from https://fandf.co/4fYVui1"
fi

# 7. Check .env
if [[ ! -f .env ]]; then
  echo "⚠️ No .env file. Copy .env.example and fill in your tokens:"
  echo "   cp .env.example .env"
fi

echo ""
echo "=== Setup Complete ==="
echo "Next steps:"
echo "  1. cp .env.example .env  (fill in tokens)"
echo "  2. tirion vortex setup --cloud eu --organization <org> --project <project>"
echo "  3. npm start"
