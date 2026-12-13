import {
  Button,
  Callout,
  Cluster,
  EmptyState,
  PageHeader,
  Pill,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Text,
  TextLink,
} from "@hackcove/ui-react";
import { useHydrated } from "@tanstack/react-router";
import { useState } from "react";
import { archiveFlag, toggleFlag } from "#/api/dashboard";
import { canEdit, useRole } from "#/api/grants";
import type { Environment, FlagRow, Project } from "#/api/types";
import { ArchiveDialog } from "./ArchiveDialog";
import { ArchivedFlags } from "./ArchivedFlags";
import { NewFlagDialog } from "./NewFlagDialog";
import { flagHref } from "./href";
import { StagePill } from "./StagePill";
import { ListControls } from "./ListControls";
import { matches } from "./text";
import { useRunner, type Run } from "./useRunner";

interface Props {
  project: Project;
  environment: Environment;
  flags: FlagRow[];
  /** Whether `flags` are the archived ones. */
  archived: boolean;
  onView: (archived: boolean) => void;
  onChanged: () => Promise<void>;
}

interface RowProps {
  project: Project;
  environment: Environment;
  flag: FlagRow;
  busy: string | null;
  run: Run;
  onArchive: (flag: FlagRow) => void;
  /** An editor or an admin: a viewer gets the state as text and no archive button. */
  editable: boolean;
}

function ToggleCell({
  project,
  environment,
  flag,
  busy,
  run,
  editable,
}: Omit<RowProps, "onArchive">) {
  // Disabled until hydrated: before React attaches the handlers a click would do nothing, and nothing would say so.
  const hydrated = useHydrated();
  if (flag.on === null)
    return (
      <Text as="span" tone="muted">
        unknown
      </Text>
    );
  if (!editable)
    return <Pill tone={flag.on ? "positive" : "neutral"}>{flag.on ? "On" : "Off"}</Pill>;
  return (
    <Button
      variant="outline"
      tone={flag.on ? "positive" : undefined}
      pressed={flag.on}
      disabled={!hydrated}
      busy={busy === flag.key && "Saving"}
      aria-label={`${flag.name} in ${environment.name}`}
      onClick={() =>
        void run(flag.key, () =>
          toggleFlag({
            data: {
              project: project.key,
              env: environment.key,
              flag: flag.key,
              on: !flag.on,
              version: flag.version,
            },
          }),
        )
      }
    >
      {flag.on ? "On" : "Off"}
    </Button>
  );
}

function FlagRowView(props: RowProps) {
  const { flag, busy, onArchive } = props;
  // Disabled until hydrated: before React attaches the handlers a click would do nothing, and nothing would say so.
  const hydrated = useHydrated();
  return (
    <TableRow>
      <TableCell
        tone="strong"
        secondary={
          <Text as="span" mono tone="muted">
            {flag.key}
          </Text>
        }
      >
        <TextLink
          href={flagHref(flag.key, { project: props.project.key, env: props.environment.key })}
        >
          {flag.name}
        </TextLink>
      </TableCell>
      <TableCell>{flag.lifecycle !== null && <StagePill stage={flag.lifecycle} />}</TableCell>
      <TableCell>
        <Cluster gap="xs">
          {flag.temporary && <Pill tone="warn">temporary</Pill>}
          {flag.tags.map((tag) => (
            <Pill key={tag}>{tag}</Pill>
          ))}
        </Cluster>
      </TableCell>
      <TableCell>
        <ToggleCell {...props} />
      </TableCell>
      <TableCell tone="muted">{flag.lastEvaluated ?? "never"}</TableCell>
      {props.editable && (
        <TableCell align="end">
          <Button
            variant="ghost"
            tone="danger"
            aria-label={`Archive ${flag.name}`}
            disabled={!hydrated || busy !== null}
            onClick={() => onArchive(flag)}
          >
            Archive
          </Button>
        </TableCell>
      )}
    </TableRow>
  );
}

interface TableProps extends Omit<RowProps, "flag"> {
  flags: FlagRow[];
}

function FlagTable({ flags, ...row }: TableProps) {
  const { project, environment } = row;
  return (
    <Table label={`Flags in ${project.name}, ${environment.name}`}>
      <TableHead>
        <TableRow>
          <TableHeaderCell>Flag</TableHeaderCell>
          <TableHeaderCell>Stage</TableHeaderCell>
          <TableHeaderCell>Tags</TableHeaderCell>
          <TableHeaderCell>{environment.name}</TableHeaderCell>
          <TableHeaderCell>Last evaluated</TableHeaderCell>
          {row.editable && <TableHeaderCell label="Actions" />}
        </TableRow>
      </TableHead>
      <TableBody>
        {flags.map((flag) => (
          <FlagRowView key={flag.key} flag={flag} {...row} />
        ))}
      </TableBody>
    </Table>
  );
}

function count(shown: number, total: number): string {
  if (shown === total) return `${total} ${total === 1 ? "flag" : "flags"}`;
  return `${shown} of ${total}`;
}

interface ListProps extends TableProps {
  total: number;
  query: string;
  onCreate: () => void;
}

/** The empty states, or the table. */
function Results({ total, query, onCreate, flags, ...row }: ListProps) {
  const { project, environment } = row;
  // Disabled until hydrated: before React attaches the handlers a click would do nothing, and nothing would say so.
  const hydrated = useHydrated();
  if (total === 0) {
    const create = (
      <Button disabled={!hydrated} onClick={onCreate}>
        Create the first flag
      </Button>
    );
    return (
      <EmptyState title="No flags yet" {...(row.editable ? { actions: create } : {})}>
        Flags you create in {project.name} appear here, with their state in {environment.name}.
      </EmptyState>
    );
  }
  if (flags.length === 0) {
    return (
      <EmptyState title="No flags match">
        Nothing in {project.name} matches “{query}”.
      </EmptyState>
    );
  }
  return <FlagTable flags={flags} {...row} />;
}

export function FlagList({ project, environment, flags, archived, onView, onChanged }: Props) {
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [archiving, setArchiving] = useState<FlagRow | null>(null);
  const { busy, problem, run } = useRunner(onChanged);
  // Disabled until hydrated: before React attaches the handlers a click would do nothing, and nothing would say so.
  const hydrated = useHydrated();
  const editable = canEdit(useRole(project.key));

  const shown = flags.filter((flag) => matches(flag, query));

  return (
    <Stack width="full">
      <PageHeader
        title="Flags"
        description={`${project.name} · ${environment.name}`}
        actions={
          archived || !editable ? undefined : (
            <Button disabled={!hydrated} onClick={() => setCreating(true)}>
              New flag
            </Button>
          )
        }
      />
      {problem !== null && (
        <Callout tone="danger" title="That did not work">
          {problem}
        </Callout>
      )}
      <ListControls
        archived={archived}
        onView={onView}
        query={query}
        onQuery={setQuery}
        summary={count(shown.length, flags.length)}
      />
      {archived ? (
        <ArchivedFlags
          project={project}
          environment={environment}
          flags={shown}
          total={flags.length}
          query={query}
          busy={busy}
          run={run}
          editable={editable}
        />
      ) : (
        <Results
          project={project}
          environment={environment}
          flags={shown}
          total={flags.length}
          query={query}
          busy={busy}
          run={run}
          onArchive={setArchiving}
          editable={editable}
          onCreate={() => setCreating(true)}
        />
      )}
      {creating && (
        <NewFlagDialog
          project={project}
          onClose={() => setCreating(false)}
          onCreated={async () => {
            setCreating(false);
            await onChanged();
          }}
        />
      )}
      {archiving !== null && (
        <ArchiveDialog
          flag={archiving}
          onCancel={() => setArchiving(null)}
          onConfirm={(flag) => {
            setArchiving(null);
            void run(flag.key, () =>
              archiveFlag({ data: { project: project.key, flag: flag.key } }),
            );
          }}
        />
      )}
    </Stack>
  );
}
