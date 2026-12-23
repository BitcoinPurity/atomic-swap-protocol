import os
import subprocess
from pathlib import Path


def resolve_browser_runtime(engine):
    browsers = os.environ.get('PLAYWRIGHT_BROWSERS_PATH')
    executable = os.environ.get('PURITY_CHROMIUM_EXECUTABLE') if engine == 'chromium' else None
    if engine == 'firefox' and 'PURITY_FIREFOX_EXECUTABLE' in os.environ:
        executable = os.environ['PURITY_FIREFOX_EXECUTABLE']
        if not Path(executable).is_absolute():
            raise ValueError('Expected absolute Firefox executable')
    if not executable:
        if engine == 'chromium' and not browsers:
            executable = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
        else:
            executable = subprocess.check_output([
                'node', '--input-type=module', '-e',
                "import {chromium,firefox,webkit} from 'playwright'; console.log(({chromium,firefox,webkit})[process.argv[1]].executablePath());",
                engine], text=True).strip()
    executable = Path(executable).resolve()
    if browsers and browsers != '0':
        root = Path(browsers).resolve()
        directory = root / executable.relative_to(root).parts[0]
    else:
        directory = next(p for p in executable.parents if (
            p.suffix == '.app' if engine == 'chromium' or (
                engine == 'firefox' and 'PURITY_FIREFOX_EXECUTABLE' in os.environ)
            else p.parent.name in ['ms-playwright', '.local-browsers']))
    return str(executable), directory
