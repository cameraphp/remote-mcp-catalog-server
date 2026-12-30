import { createHash } from 'node:crypto';
import * as z from 'zod/v4';
import catalogJson from '../../fixtures/catalog.json' with { type: 'json' };
import projectsJson from '../../fixtures/projects.json' with { type: 'json' };
import { catalogFixtureSchema, type Product } from '../../packages/contracts/catalog.ts';
import { projectIdSchema } from '../../packages/contracts/tools.ts';

const projectFixtureSchema = z.strictObject({
  issuer: z.string().min(1),
  principals: z.array(
    z.strictObject({
      sub: z.string().min(1),
      projects: z.array(z.strictObject({ id: projectIdSchema, name: z.string().min(1), is_default: z.boolean() })),
    }),
  ),
});

export interface ProjectSeed {
  id: string;
  name: string;
  isDefault: boolean;
  ownerIss: string;
  ownerSub: string;
}

/** Validates the fixture on every start; an invalid catalog stops the backend. */
export function loadCatalogFixture(): Product[] {
  return catalogFixtureSchema.parse(catalogJson);
}

export function loadProjectFixture(): ProjectSeed[] {
  const fixture = projectFixtureSchema.parse(projectsJson);
  return fixture.principals.flatMap((principal) =>
    principal.projects.map((project) => ({
      id: project.id,
      name: project.name,
      isDefault: project.is_default,
      ownerIss: fixture.issuer,
      ownerSub: principal.sub,
    })),
  );
}

export function catalogRevision(products: readonly Product[]): string {
  return createHash('sha256').update(JSON.stringify(products)).digest('hex').slice(0, 12);
}
