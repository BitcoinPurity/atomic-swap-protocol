"""Observe a 1,000-output preimage carrier through each Electrum index."""
from public_preimage import main


if __name__ == '__main__':
    main(('large',),report_name='public-summary.json')
