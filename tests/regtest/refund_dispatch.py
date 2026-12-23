"""Current-time signed agreement refund dispatch on isolated BTC1/BTC regtest."""
import json
import subprocess



def spend_fixture(binary, payload):
    result = subprocess.run(
        [binary, '--public-regtest-fixtures'], input=json.dumps(payload),
        text=True, capture_output=True,
    )
    if result.returncode:
        raise RuntimeError(f'refund fixture failed: {result.stderr.strip()}')
    return json.loads(result.stdout)
