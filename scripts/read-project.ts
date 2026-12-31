import { encodePrincipal, PRINCIPAL_HEADER, projectViewSchema, SCOPES } from '../packages/contracts/internal.ts';
import { requiredSecret } from '../packages/runtime/env.ts';

/**
 * Operator check, run next to the backend: shows a stored default project through the private API. The user is a fixture
 * principal named in the argument, or the one in OWNER_ISSUER and OWNER_SUBJECT. Notes and the user are not printed.
 */
const iss = process.env.OWNER_ISSUER ?? 'urn:lab:local';
const sub = process.env.OWNER_SUBJECT ?? process.argv[2] ?? 'designer-a';
const response = await fetch(`http://127.0.0.1:${process.env.PORT ?? '3001'}/internal/projects/default`, {
  headers: {
    authorization: `Bearer ${requiredSecret(process.env, 'SERVICE_CREDENTIAL')}`,
    [PRINCIPAL_HEADER]: encodePrincipal({ iss, sub, scopes: [SCOPES.projectsRead] }),
  },
});
if (!response.ok) {
  console.error(`The backend answered ${response.status}.`);
  process.exit(1);
}
const view = projectViewSchema.parse(await response.json());
const lines = view.lines.map((line) => `${line.product_id}x${line.quantity}`).join(',');
console.log(
  `project=${view.project_id} revision=${view.revision} audit_events=${view.audit_event_count} ` +
    `subtotal_usd_cents=${view.subtotal_minor} lines=${lines}`,
);
