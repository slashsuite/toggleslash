import { PageHeader, Stack, Text } from "@hackcove/ui-react";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { ComponentProps } from "react";
import { adminProjects } from "#/api/grants";
import { loadKeys } from "#/api/operator";
import type { ApiKey } from "#/api/types";
import { KeysPanel } from "#/components/KeysPanel";
import { NeedsEnvironment } from "#/components/NeedsEnvironment";
import { OperatorSwitchers } from "#/components/OperatorSwitchers";
import { ServerDown, Shell } from "#/components/Shell";
import { param, type ProjectSearch } from "#/routes/-search";

export const Route = createFileRoute("/keys")({
  validateSearch: (raw: Record<string, unknown>): ProjectSearch => ({
    project: param(raw["project"]),
    env: param(raw["env"]),
  }),
  loaderDeps: ({ search }) => ({ project: search.project, env: search.env }),
  // A viewer or an editor gets no keys call: the server would refuse it, and the page says who may.
  loader: ({ deps, context }) =>
    loadKeys({ data: { ...deps, adminOn: adminProjects(context.access) } }),
  component: Keys,
});

function Keys() {
  const loaded = Route.useLoaderData();
  const router = useRouter();
  const navigate = Route.useNavigate();
  if (!loaded.ok) {
    return <ServerDown failure={loaded.failure} onRetry={() => void router.invalidate()} />;
  }
  const { project, environment } = loaded;
  return (
    <Shell
      active="keys"
      project={project?.key}
      env={environment?.key}
      controls={
        <OperatorSwitchers loaded={loaded} onChoose={(search) => void navigate({ search })} />
      }
    >
      {project === null || environment === null ? (
        <NeedsEnvironment project={project} what="SDK keys" />
      ) : (
        <KeysOrNote
          // A new project or environment starts with no key on show and no open dialog.
          key={`${project.key}/${environment.key}`}
          project={project}
          environment={environment}
          keys={loaded.keys}
          onChanged={() => router.invalidate()}
        />
      )}
    </Shell>
  );
}

/** The keys, or for a person who is not a project admin, a note saying who can see them. */
function KeysOrNote({
  keys,
  ...props
}: Omit<ComponentProps<typeof KeysPanel>, "keys"> & { keys: ApiKey[] | null }) {
  if (keys !== null) return <KeysPanel keys={keys} {...props} />;
  const title = `${props.project.name} · ${props.environment.name}`;
  return (
    <Stack width="full">
      <PageHeader title="SDK keys" description={title} />
      <Text tone="muted">Only a project admin can see and manage SDK keys.</Text>
    </Stack>
  );
}
