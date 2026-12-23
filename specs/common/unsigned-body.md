# Local unsigned wire preflight

`purity_wire::validate_unsigned(body, VerifyTime)` validates fields for local review. It MUST reject input already containing event_id or signature and MUST NOT return a VerifiedEvent or authenticate the author.

The implementation reuses the signed verifier's schema/size/integer/time/extension header checks and payload commitment checks. Temporary zero event-id/signature fields exist solely to validate the unchanged event schema; they are never returned as an event. Canonical strict parsing and valid x-only author encoding are required. No signing key is used, and no signature is created.

The signed verifier MUST continue to check header, event digest, BIP340 signature, then payload commitments in the original order. This API does not create a new wire version or a second canonical encoding. An unsigned review result MUST NOT be treated as a relay-authenticated message or as permission to send, accept, fund or reveal a secret.
