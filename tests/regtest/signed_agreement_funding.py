"""Signed ORDER/TAKE/ACCEPT terms fund both actual isolated regtest chains."""
import json
import subprocess



def agreement_fixture(binary, **request):
    result = subprocess.run(
        [binary, '--public-regtest-fixtures'], input=json.dumps(request),
        text=True, capture_output=True,
    )
    if result.returncode:
        raise RuntimeError(f'Agreement fixture failed: {result.stderr.strip()}')
    return json.loads(result.stdout)
