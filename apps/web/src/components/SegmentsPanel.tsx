import {
  Button,
  Callout,
  Cluster,
  EmptyState,
  PageHeader,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Text,
} from "@hackcove/ui-react";
import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { canEdit, useRole } from "#/api/grants";
import { deleteSegment } from "#/api/operator";
import type { Environment, KindMembers, Project, Segment } from "#/api/types";
import { EditSegmentDialog } from "./SegmentEditDialog";
import { DeleteSegmentDialog, NewSegmentDialog } from "./SegmentDialogs";
import { ruleCount } from "./text";
import { useRunner } from "./useRunner";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** User keys plus every key of the other kinds. */
function memberCount(users: string[], others: KindMembers[]): number {
  return others.reduce((n, o) => n + o.values.length, users.length);
}

interface TableProps {
  project: Project;
  environment: Environment;
  segments: Segment[];
  onEdit: (segment: Segment) => void;
  onDelete: (segment: Segment) => void;
  /** An editor or an admin: a viewer gets the table with no buttons. */
  editable: boolean;
}

function SegmentTable(props: TableProps) {
  const { project, environment, segments, onEdit, onDelete, editable } = props;
  // Disabled until hydrated: before React attaches the handlers a click would do nothing, and nothing would say so.
  const hydrated = useHydrated();
  return (
    <Table label={`Segments in ${project.name}, ${environment.name}`}>
      <TableHead>
        <TableRow>
          <TableHeaderCell>Key</TableHeaderCell>
          <TableHeaderCell>Included</TableHeaderCell>
          <TableHeaderCell>Excluded</TableHeaderCell>
          <TableHeaderCell>Rules</TableHeaderCell>
          {editable && <TableHeaderCell label="Actions" />}
        </TableRow>
      </TableHead>
      <TableBody>
        {segments.map((segment) => (
          <TableRow key={segment.key}>
            <TableCell tone="strong" mono>
              {segment.key}
            </TableCell>
            <TableCell>
              {plural(
                memberCount(segment.included, segment.includedContexts),
                "context",
                "contexts",
              )}
            </TableCell>
            <TableCell>
              {plural(
                memberCount(segment.excluded, segment.excludedContexts),
                "context",
                "contexts",
              )}
            </TableCell>
            <TableCell>{plural(ruleCount(segment.rules) ?? 0, "rule", "rules")}</TableCell>
            {editable && (
              <TableCell align="end">
                <Cluster gap="xs" wrap={false} justify="end">
                  <Button
                    variant="outline"
                    disabled={!hydrated}
                    aria-label={`Edit ${segment.key}`}
                    onClick={() => onEdit(segment)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    tone="danger"
                    disabled={!hydrated}
                    aria-label={`Delete ${segment.key}`}
                    onClick={() => onDelete(segment)}
                  >
                    Delete
                  </Button>
                </Cluster>
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function NoSegments({
  environment,
  onCreate,
}: {
  environment: Environment;
  /** `null` for a viewer, who cannot create one. */
  onCreate: (() => void) | null;
}) {
  // Disabled until hydrated: before React attaches the handlers a click would do nothing, and nothing would say so.
  const hydrated = useHydrated();
  const actions =
    onCreate === null
      ? {}
      : {
          actions: (
            <Button disabled={!hydrated} onClick={onCreate}>
              Create the first segment
            </Button>
          ),
        };
  return (
    <EmptyState title="No segments yet" {...actions}>
      A segment is a reusable group of contexts that flag rules can name. None exists in{" "}
      {environment.name} yet.
    </EmptyState>
  );
}

interface Props {
  project: Project;
  environment: Environment;
  segments: Segment[];
  onChanged: () => Promise<void>;
}

/** The note for a person who may not change segments, and the last failure. */
function Notes({ editable, problem }: { editable: boolean; problem: string | null }) {
  return (
    <>
      {!editable && (
        <Text tone="muted">
          Only an editor or a project admin can create, change or delete a segment.
        </Text>
      )}
      {problem !== null && (
        <Callout tone="danger" title="That did not work">
          {problem}
        </Callout>
      )}
    </>
  );
}

/** The environment's segments: create, edit and delete. */
export function SegmentsPanel({ project, environment, segments, onChanged }: Props) {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Segment | null>(null);
  const [deleting, setDeleting] = useState<Segment | null>(null);
  const { busy, problem, run, clear } = useRunner(onChanged);
  // Disabled until hydrated: before React attaches the handlers a click would do nothing, and nothing would say so.
  const hydrated = useHydrated();
  const editable = canEdit(useRole(project.key));

  /** A new action clears the last failure. */
  function open(action: () => void) {
    clear();
    action();
  }

  async function remove(segment: Segment) {
    await run(segment.key, () =>
      deleteSegment({ data: { project: project.key, env: environment.key, segment: segment.key } }),
    );
    setDeleting(null);
  }
  const create = () => open(() => setCreating(true));

  return (
    <Stack width="full">
      <PageHeader
        title="Segments"
        description={`${project.name} · ${environment.name}`}
        actions={
          editable ? (
            <Button disabled={!hydrated} onClick={create}>
              New segment
            </Button>
          ) : undefined
        }
      />
      <Notes editable={editable} problem={problem} />
      {segments.length === 0 ? (
        <NoSegments environment={environment} onCreate={editable ? create : null} />
      ) : (
        <SegmentTable
          project={project}
          environment={environment}
          segments={segments}
          editable={editable}
          onEdit={(segment) => open(() => setEditing(segment))}
          onDelete={(segment) => open(() => setDeleting(segment))}
        />
      )}
      {creating && (
        <NewSegmentDialog
          project={project}
          environment={environment}
          onClose={() => setCreating(false)}
          onCreated={(segment) => {
            setCreating(false);
            setEditing(segment);
            void onChanged();
          }}
        />
      )}
      {deleting !== null && (
        <DeleteSegmentDialog
          segment={deleting}
          busy={busy !== null}
          onCancel={() => setDeleting(null)}
          onConfirm={(segment) => void remove(segment)}
        />
      )}
      {editing !== null && (
        <EditSegmentDialog
          project={project}
          environment={environment}
          segment={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await onChanged();
          }}
        />
      )}
    </Stack>
  );
}
