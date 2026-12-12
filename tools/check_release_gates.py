"""Validate the audit's explicit language/device release evidence.

Normal CI validates the record without claiming manual passes. Deployment must
supply --require-complete; the audit requires those human/platform checks first.
"""
import argparse
import json
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--require-complete', action='store_true')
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
