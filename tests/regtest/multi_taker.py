"""Two independent half fills settled by three native clients on isolated Core nodes."""
import argparse
from pathlib import Path



def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--bitcoin', required=True)
    parser.add_argument('--purity', required=True)
    parser.add_argument('--agent', required=True)
    parser.add_argument('--negotiator', required=True)
    parser.add_argument('--funding-probe', required=True)
    parser.add_argument('--receipt-probe')
    parser.add_argument('--receipt-proposals', action='store_true')
    parser.add_argument('--receipt-transport', action='store_true')
    parser.add_argument('--receipt-agent', action='store_true')
    parser.add_argument('--public-receipts', action='store_true')
    parser.add_argument('--public-receipt-agent', action='store_true')
    parser.add_argument('--public-receipt-publication', action='store_true')
    parser.add_argument('--public-receipt-relay', action='store_true')
    parser.add_argument('--public-receipt-publication-agent', action='store_true')
    parser.add_argument('--public-receipt-inbox-agent', action='store_true')
    parser.add_argument('--public-receipt-lifecycle', action='store_true')
    parser.add_argument('--public-receipt-recovery', action='store_true')
    parser.add_argument('--public-receipt-checkpoint', action='store_true')
    parser.add_argument('--receipt-continuous', action='store_true')
    parser.add_argument('--recovery-cli')
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--buy', action='store_true')
    parser.add_argument('--report', required=True)
    parser.add_argument('--keep-failure', action='store_true')
    args = parser.parse_args()
    if args.receipt_continuous and not args.receipt_probe:
        parser.error('continuous receipts require receipt probe')
    if args.receipt_continuous and any([args.receipt_proposals, args.receipt_agent, args.receipt_transport,
        args.public_receipts, args.public_receipt_agent, args.public_receipt_publication, args.public_receipt_relay,
        args.public_receipt_publication_agent, args.public_receipt_inbox_agent, args.public_receipt_lifecycle,
        args.public_receipt_recovery, args.public_receipt_checkpoint]):
        parser.error('continuous receipts run separately from other receipt matrices')
    if args.public_receipt_checkpoint and not args.receipt_proposals:
        parser.error('receipt checkpoint requires approved proposals')
    if args.public_receipt_checkpoint and any([args.receipt_agent, args.receipt_transport, args.public_receipts,
        args.public_receipt_agent, args.public_receipt_publication, args.public_receipt_relay,
        args.public_receipt_publication_agent, args.public_receipt_inbox_agent,
        args.public_receipt_lifecycle, args.public_receipt_recovery]):
        parser.error('receipt checkpoint runs separately from other receipt matrices')
    if args.public_receipt_recovery and not args.receipt_proposals:
        parser.error('receipt recovery requires approved proposals')
    if args.public_receipt_recovery and not args.recovery_cli:
        parser.error('receipt recovery requires recovery CLI')
    if args.public_receipt_lifecycle and not args.receipt_proposals:
        parser.error('receipt lifecycle requires approved proposals')
    if args.public_receipt_lifecycle and not args.recovery_cli:
        parser.error('receipt lifecycle requires recovery CLI')
    if args.receipt_proposals and not args.receipt_probe:
        parser.error('receipt proposals require receipt probe')
    if args.receipt_transport and not args.receipt_proposals:
        parser.error('receipt transport requires approved proposals')
    if args.receipt_agent and not args.receipt_probe:
        parser.error('receipt agent requires receipt probe')
    if (args.public_receipts or args.public_receipt_agent or args.public_receipt_publication or args.public_receipt_relay or args.public_receipt_publication_agent or args.public_receipt_inbox_agent) and not args.receipt_proposals:
        parser.error('public receipts require private proposals')
    if Path(args.report).exists():
        parser.error('report must be new')
    parser.error('Core RPC fixture retired. Run the Electrum scenarios listed in tests/regtest/README.md.')


if __name__ == '__main__':
    main()
