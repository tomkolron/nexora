import sys
from pathlib import Path

# Make the parent package importable from tests/
sys.path.insert(0, str(Path(__file__).parent.parent))

import pytest
