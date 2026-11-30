import os
import sys
from pathlib import Path

# Add project root and src directory to PYTHONPATH for Vercel serverless functions
ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "src"))
sys.path.insert(0, str(ROOT_DIR))

from stock_engine.api.main import app

# Vercel ASGI application entrypoint
app = app
