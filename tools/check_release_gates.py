"""Validate the audit's explicit language/device release evidence.

Normal CI validates the record without claiming manual passes. Deployment accepts
completed reviews or an explicit owner publication decision for this exact release.
--require-complete remains strict and never treats authorization as review evidence.
"""
import argparse
import json
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--require-complete', action='store_true')
parser.add_argument('--for-deployment', action='store_true')
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
record = json.loads((root / 'docs/release-readiness.json').read_text())
version = json.loads((root / 'web/data.json').read_text())['version']
if record.get('release') != version:
    raise SystemExit('Release evidence does not match the application version')
required = {'coptic_copy', 'egyptian_copy', 'physical_iphone_ipad_and_installed_pwa',
            'contrast_zoom_and_assistive_technology'}
if set(record.get('checks', {})) != required:
    raise SystemExit('Release evidence is missing a required audit category')
pending = []
for name, check in record['checks'].items():
    if check.get('status') not in {'pending', 'complete'}:
        raise SystemExit(f'Invalid review status: {name}')
    if check['status'] == 'complete' and not check.get('evidence', '').strip():
        raise SystemExit(f'A completed review needs concrete evidence: {name}')
    if check['status'] != 'complete':
        pending.append(name)
print(f'Renpet {version}: {len(required) - len(pending)}/{len(required)} manual release checks complete')
if args.require_complete and pending:
    raise SystemExit('Deployment blocked by the audit release requirements: ' + ', '.join(sorted(pending)))

if args.for_deployment and pending:
    authorization = record.get('publication_authorization', {})
    if not (authorization.get('release') == version
            and authorization.get('decision') == 'publish_with_pending_manual_reviews'
            and authorization.get('authorized_by') == 'repository_owner'
            and authorization.get('instruction', '').strip()
            and authorization.get('date', '').strip()):
        raise SystemExit('Deployment needs completed reviews or explicit owner authorization for this release')
    print(f'Owner authorized publication of {version} with pending manual reviews; review statuses remain pending')
