"use client";

import { useState } from "react";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  Kbd,
  Meter,
  Panel,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  Textarea,
  ToastProvider,
  useToast,
} from "@/components/ui";

const rows = [
  { id: "BRD-0142", name: "Q4 Launch", tasks: 41, status: "good" as const },
  { id: "BRD-0143", name: "Platform", tasks: 27, status: "warning" as const },
  { id: "BRD-0144", name: "Growth", tasks: 12, status: "critical" as const },
];

function ToastDemo() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        onClick={() =>
          toast.show({ title: "Board saved", description: "Synthetic data only", tone: "success" })
        }
      >
        Success toast
      </Button>
      <Button
        onClick={() =>
          toast.show({ title: "Sync failed", description: "Retrying in 5 s", tone: "error" })
        }
      >
        Error toast
      </Button>
    </div>
  );
}

function ThemeToggle() {
  return (
    <div className="flex gap-2">
      <Button onClick={() => document.documentElement.setAttribute("data-theme", "dark")}>
        Dark
      </Button>
      <Button onClick={() => document.documentElement.setAttribute("data-theme", "light")}>
        Light
      </Button>
    </div>
  );
}

export function Gallery() {
  const [open, setOpen] = useState(false);
  return (
    <ToastProvider>
      <main className="mx-auto flex w-full max-w-[1100px] flex-col gap-4 p-4 md:p-6">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-[20px] font-medium">UI primitives</h1>
            <p className="text-[12px] text-text-2">
              Precision Console. All data on this page is synthetic.
            </p>
          </div>
          <ThemeToggle />
        </header>

        <div className="grid gap-4 md:grid-cols-2">
          <Panel title="Buttons">
            <div className="flex flex-wrap items-center gap-2 p-3">
              <Button variant="primary">Primary</Button>
              <Button>Secondary</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="danger">Danger</Button>
              <Button disabled>Disabled</Button>
              <IconButton label="Add" icon="plus" variant="secondary" />
              <IconButton label="Search" icon="search" />
            </div>
          </Panel>

          <Panel title="Badges">
            <div className="flex flex-wrap items-center gap-2 p-3">
              <Badge>Synthetic data</Badge>
              <Badge>Billing: fake</Badge>
              <StatusBadge status="good">Healthy</StatusBadge>
              <StatusBadge status="warning">Near limit</StatusBadge>
              <StatusBadge status="serious">Degraded</StatusBadge>
              <StatusBadge status="critical">Failed</StatusBadge>
              <span className="flex items-center gap-1 text-[12px] text-text-2">
                Command palette <Kbd>Ctrl</Kbd>
                <Kbd>K</Kbd>
              </span>
            </div>
          </Panel>

          <Panel title="Fields">
            <div className="flex flex-col gap-3 p-3">
              <Input label="Board name" placeholder="Q4 Launch" hint="Visible to every member" />
              <Input
                label="Email"
                defaultValue="not-an-email"
                error="Enter a valid email address"
              />
              <Select
                label="Role"
                options={[
                  { value: "member", label: "Member" },
                  { value: "admin", label: "Admin" },
                  { value: "viewer", label: "Viewer" },
                ]}
              />
              <Textarea label="Notes" placeholder="Optional" />
            </div>
          </Panel>

          <Panel title="Usage meters">
            <div className="flex flex-col gap-3 p-3">
              <Meter label="Boards" value={1} max={2} />
              <Meter label="AI actions" value={9} max={10} />
              <Meter label="Seats" value={3} max={3} />
            </div>
          </Panel>

          <Panel title="Boards" className="md:col-span-2" actions={<Badge>3 rows</Badge>}>
            <Table
              caption="Boards"
              columns={[
                {
                  key: "id",
                  header: "ID",
                  render: (r) => <span className="font-mono">{r.id}</span>,
                },
                { key: "name", header: "Name" },
                { key: "tasks", header: "Tasks", numeric: true },
                {
                  key: "status",
                  header: "Status",
                  render: (r) => (
                    <StatusBadge status={r.status}>
                      {r.status === "good"
                        ? "Healthy"
                        : r.status === "warning"
                          ? "At risk"
                          : "Blocked"}
                    </StatusBadge>
                  ),
                },
              ]}
              rows={rows}
            />
          </Panel>

          <Panel title="Dialog and toast">
            <div className="flex flex-col gap-3 p-3">
              <div>
                <Button variant="primary" onClick={() => setOpen(true)}>
                  Open dialog
                </Button>
              </div>
              <ToastDemo />
            </div>
          </Panel>

          <Panel title="Loading">
            <div className="flex flex-col gap-2 p-3">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-[34px] w-full" />
              <Skeleton className="h-[34px] w-full" />
            </div>
          </Panel>

          <Panel title="Empty">
            <EmptyState
              title="No boards yet"
              description="Create a board to start planning."
              action={<Button variant="primary">New board</Button>}
            />
          </Panel>

          <Panel title="Error">
            <ErrorState
              title="Could not load boards"
              description="The request failed. Nothing was changed."
              onRetry={() => undefined}
            />
          </Panel>
        </div>

        <Dialog
          open={open}
          onOpenChange={setOpen}
          title="Rename board"
          description="Names are visible to every member of the organization."
        >
          <Input label="Name" defaultValue="Q4 Launch" />
          <div className="flex justify-end gap-2">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => setOpen(false)}>
              Save
            </Button>
          </div>
        </Dialog>
      </main>
    </ToastProvider>
  );
}
