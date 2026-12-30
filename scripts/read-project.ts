import { encodePrincipal, PRINCIPAL_HEADER, projectViewSchema, SCOPES } from '../packages/contracts/internal.ts';
import { requiredSecret } from '../packages/runtime/env.ts';

/**
 * Operator check, run inside the backend container: shows the stored default project of a fixture principal through the
 * private API. Notes are left out of the output.
 */
const sub = process.argv[2] ?? 'designer-a';
const response = await fetch(`http://127.0.0.1:${process.env.PORT ?? '3001'}/internal/projects/default`, {
  headers: {
    authorization: `Bearer ${requiredSecret(process.env, 'SERVICE_CREDENTIAL')}`,
    [PRINCIPAL_HEADER]: encodePrincipal({ iss: 'urn:lab:local', sub, scopes: [SCOPES.projectsRead] }),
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
