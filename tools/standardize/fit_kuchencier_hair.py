"""Compatibility entry point for fitting Kuchencier hair; see hair.md."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fit_hair import main

if __name__ == '__main__':
    if '--' in sys.argv:
        sys.argv.insert(sys.argv.index('--') + 1, 'Kuchencier')
    else:
        sys.argv.extend(['--', 'Kuchencier'])
    main()
