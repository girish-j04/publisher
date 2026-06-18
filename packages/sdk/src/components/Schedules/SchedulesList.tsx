import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import {
   Box,
   Chip,
   CircularProgress,
   IconButton,
   Stack,
   Switch,
   Table,
   TableBody,
   TableCell,
   TableHead,
   TableRow,
   Tooltip,
   Typography,
} from "@mui/material";
import { Schedule, ScheduleLastRunStatusEnum } from "../../client";
import DeleteScheduleDialog from "./DeleteScheduleDialog";
import ScheduleFormDialog, { ScheduleFormValues } from "./ScheduleFormDialog";

function formatTime(iso?: string | null): string {
   if (!iso) return "—";
   const d = new Date(iso);
   return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

const STATUS_COLOR: Record<
   ScheduleLastRunStatusEnum,
   "success" | "error" | "warning"
> = {
   SUCCESS: "success",
   FAILED: "error",
   SKIPPED: "warning",
};

function LastRunCell({ schedule }: { schedule: Schedule }) {
   if (!schedule.lastRunStatus) {
      return <Typography variant="body2">Never run</Typography>;
   }
   return (
      <Box>
         <Chip
            label={schedule.lastRunStatus}
            size="small"
            color={STATUS_COLOR[schedule.lastRunStatus]}
            variant="outlined"
         />
         <Typography variant="caption" color="text.secondary" display="block">
            {formatTime(schedule.lastRunAt)}
         </Typography>
      </Box>
   );
}

type SchedulesListProps = {
   schedules: Schedule[];
   mutable: boolean;
   isMutating: boolean;
   /** Id of a schedule whose run is currently in flight, if any. */
   runningScheduleId?: string;
   packageNames: string[];
   onRunNow: (schedule: Schedule) => void;
   onToggleEnabled: (schedule: Schedule) => void;
   onEditSubmit: (
      schedule: Schedule,
      values: ScheduleFormValues,
   ) => Promise<unknown>;
   onDelete: (schedule: Schedule) => Promise<unknown>;
};

export default function SchedulesList({
   schedules,
   mutable,
   isMutating,
   runningScheduleId,
   packageNames,
   onRunNow,
   onToggleEnabled,
   onEditSubmit,
   onDelete,
}: SchedulesListProps) {
   if (schedules.length === 0) {
      return (
         <Typography variant="body2" color="text.secondary">
            No schedules yet.
            {mutable && " Create one to run a package on a cron cadence."}
         </Typography>
      );
   }

   return (
      <Table size="small">
         <TableHead>
            <TableRow>
               <TableCell>Name</TableCell>
               <TableCell>Target package</TableCell>
               <TableCell>Cron</TableCell>
               <TableCell>Enabled</TableCell>
               <TableCell>Next run</TableCell>
               <TableCell>Last run</TableCell>
               {mutable && <TableCell align="right">Actions</TableCell>}
            </TableRow>
         </TableHead>
         <TableBody>
            {schedules.map((schedule) => {
               const isRunning = schedule.id === runningScheduleId;
               return (
                  <TableRow key={schedule.id} hover>
                     <TableCell>{schedule.name}</TableCell>
                     <TableCell>{schedule.packageName}</TableCell>
                     <TableCell>
                        <Typography variant="body2" fontFamily="monospace">
                           {schedule.cron}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                           {schedule.timezone}
                        </Typography>
                     </TableCell>
                     <TableCell>
                        <Switch
                           size="small"
                           checked={schedule.enabled ?? false}
                           disabled={!mutable || isMutating}
                           onChange={() => onToggleEnabled(schedule)}
                           inputProps={{
                              "aria-label": `Toggle ${schedule.name} enabled`,
                           }}
                        />
                     </TableCell>
                     <TableCell>{formatTime(schedule.nextRunAt)}</TableCell>
                     <TableCell>
                        {isRunning ? (
                           <Stack
                              direction="row"
                              spacing={1}
                              alignItems="center"
                           >
                              <CircularProgress size={14} />
                              <Typography
                                 variant="body2"
                                 color="text.secondary"
                              >
                                 Running…
                              </Typography>
                           </Stack>
                        ) : (
                           <LastRunCell schedule={schedule} />
                        )}
                     </TableCell>
                     {mutable && (
                        <TableCell align="right">
                           <Tooltip
                              title={isRunning ? "Run in progress" : "Run now"}
                           >
                              <span>
                                 <IconButton
                                    size="small"
                                    disabled={isMutating || isRunning}
                                    onClick={() => onRunNow(schedule)}
                                    aria-label={`Run ${schedule.name} now`}
                                 >
                                    <PlayArrowIcon fontSize="small" />
                                 </IconButton>
                              </span>
                           </Tooltip>
                           <ScheduleFormDialog
                              mode="edit"
                              initial={schedule}
                              packageNames={packageNames}
                              isSubmitting={isMutating}
                              onSubmit={(values) =>
                                 onEditSubmit(schedule, values)
                              }
                           />
                           <DeleteScheduleDialog
                              schedule={schedule}
                              isDeleting={isMutating}
                              onConfirm={onDelete}
                           />
                        </TableCell>
                     )}
                  </TableRow>
               );
            })}
         </TableBody>
      </Table>
   );
}
