import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import RefreshIcon from "@mui/icons-material/Refresh";
import {
   Box,
   CircularProgress,
   Container,
   IconButton,
   Link,
   Snackbar,
   Stack,
   Tooltip,
   Typography,
} from "@mui/material";
import { useQueryClient } from "@tanstack/react-query";
import React, { useEffect, useState } from "react";
import {
   CreateScheduleRequest,
   Materialization,
   Schedule,
   ScheduleActionActionEnum,
   ScheduleActionTypeEnum,
   UpdateScheduleRequest,
} from "../../client";
import { isActiveStatus } from "../Materializations/utils";
import {
   useMutationWithApiError,
   useQueryWithApiError,
} from "../../hooks/useQueryWithApiError";
import { parseResourceUri } from "../../utils/formatting";
import { ApiErrorDisplay } from "../ApiErrorDisplay";
import { Loading } from "../Loading";
import { useServer } from "../ServerProvider";
import { isLatestRunActive, SCHEDULE_RUN_POLL_MS } from "./runStatus";
import ScheduleFormDialog, { ScheduleFormValues } from "./ScheduleFormDialog";
import SchedulesList from "./SchedulesList";

interface SchedulesProps {
   resourceUri: string;
   onClickPackageFile?: (to: string, event?: React.MouseEvent) => void;
}

/** Map the form's flat values to the create/update wire shape. */
function toRequest(
   values: ScheduleFormValues,
): CreateScheduleRequest & UpdateScheduleRequest {
   return {
      name: values.name.trim(),
      packageName: values.packageName.trim(),
      cron: values.cron.trim(),
      timezone: values.timezone.trim() || "UTC",
      enabled: values.enabled,
      action: {
         type: ScheduleActionTypeEnum.Materialize,
         forceRefresh: values.forceRefresh,
         autoLoadManifest: values.autoLoadManifest,
      },
   };
}

export default function Schedules({
   resourceUri,
   onClickPackageFile,
}: SchedulesProps) {
   const { apiClients, mutable } = useServer();
   const queryClient = useQueryClient();
   const { environmentName } = parseResourceUri(resourceUri);
   const [notificationMessage, setNotificationMessage] = useState("");
   // The schedule whose just-triggered run we're following for live build
   // status. `lastRunStatus` on the schedule only records *dispatch* (FLAG-4),
   // so to show RUNNING→SUCCESS we watch the materialization itself via the F6
   // `?scheduleId=` filter. Cleared once the run reaches a terminal state.
   const [watchedRun, setWatchedRun] = useState<{
      scheduleId: string;
      packageName: string;
   } | null>(null);

   const onClick =
      onClickPackageFile ??
      ((to: string) => {
         window.location.href = to;
      });

   const listQuery = useQueryWithApiError({
      queryKey: ["schedules", environmentName],
      queryFn: () => apiClients.schedules.listSchedules(environmentName),
   });

   // The target-package dropdown options for the create/edit form.
   const packagesQuery = useQueryWithApiError({
      queryKey: ["packages", environmentName],
      queryFn: () => apiClients.packages.listPackages(environmentName),
   });

   const invalidateList = () =>
      queryClient.invalidateQueries({
         queryKey: ["schedules", environmentName],
      });

   const createSchedule = useMutationWithApiError({
      mutationFn: (values: ScheduleFormValues) =>
         apiClients.schedules.createSchedule(
            environmentName,
            toRequest(values),
         ),
      onSuccess() {
         setNotificationMessage("Schedule created");
         invalidateList();
      },
      onError(error) {
         setNotificationMessage(error.message);
      },
   });

   const updateSchedule = useMutationWithApiError({
      mutationFn: (vars: { id: string; body: UpdateScheduleRequest }) =>
         apiClients.schedules.updateSchedule(
            environmentName,
            vars.id,
            vars.body,
         ),
      onSuccess() {
         setNotificationMessage("Schedule updated");
         invalidateList();
      },
      onError(error) {
         setNotificationMessage(error.message);
      },
   });

   const deleteSchedule = useMutationWithApiError({
      mutationFn: (schedule: Schedule) =>
         apiClients.schedules.deleteSchedule(
            environmentName,
            schedule.id as string,
         ),
      onSuccess() {
         setNotificationMessage("Schedule deleted");
         invalidateList();
      },
      onError(error) {
         setNotificationMessage(error.message);
      },
   });

   const runNow = useMutationWithApiError({
      mutationFn: (schedule: Schedule) =>
         apiClients.schedules.scheduleAction(
            environmentName,
            schedule.id as string,
            ScheduleActionActionEnum.Run,
         ),
      onSuccess(_data, schedule) {
         setNotificationMessage("Run started");
         // Follow the build to completion so the row reflects live status
         // without a manual refresh.
         setWatchedRun({
            scheduleId: schedule.id as string,
            packageName: schedule.packageName as string,
         });
         invalidateList();
      },
      onError(error) {
         setNotificationMessage(error.message);
         // A run-now conflict (409) still records SKIPPED on the schedule
         // server-side, so refresh the list to surface the new last-run status
         // rather than leaving the row stale until a later refetch.
         invalidateList();
      },
   });

   // Poll the watched run's materialization while it's in flight; stops on its
   // own once the latest run is terminal (or there's nothing to watch).
   const runWatchQuery = useQueryWithApiError({
      queryKey: ["scheduleRun", environmentName, watchedRun?.scheduleId],
      queryFn: () =>
         apiClients.materializations.listMaterializations(
            environmentName,
            watchedRun!.packageName,
            1, // limit: only the newest run for this schedule
            0, // offset
            watchedRun!.scheduleId,
         ),
      enabled: Boolean(watchedRun),
      refetchInterval: (query) => {
         const payload = query.state.data as
            | { data?: Materialization[] }
            | undefined;
         return isLatestRunActive(payload?.data ?? [])
            ? SCHEDULE_RUN_POLL_MS
            : false;
      },
   });

   // When the watched run reaches a terminal state, surface the outcome, refresh
   // the schedules list (so lastRun reflects it), and stop watching.
   useEffect(() => {
      if (!watchedRun || !runWatchQuery.isSuccess) return;
      const rows = (runWatchQuery.data?.data ?? []) as Materialization[];
      const latest = rows[0];
      if (latest && !isActiveStatus(latest.status)) {
         setNotificationMessage(`Run ${String(latest.status).toLowerCase()}`);
         invalidateList();
         setWatchedRun(null);
      }
      // invalidateList is a stable closure over queryClient; intentionally omitted.
      // eslint-disable-next-line react-hooks/exhaustive-deps
   }, [watchedRun, runWatchQuery.isSuccess, runWatchQuery.data]);

   // Defensive: the endpoints return arrays, but guard so an unexpected payload
   // (e.g. a stale server returning the SPA HTML for an unknown route) degrades
   // to an empty list instead of throwing during render.
   const schedules: Schedule[] = Array.isArray(listQuery.data?.data)
      ? (listQuery.data.data as Schedule[])
      : [];
   const packageNames = (
      Array.isArray(packagesQuery.data?.data) ? packagesQuery.data.data : []
   )
      .map((pkg) => pkg.name as string)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));

   const isMutating =
      createSchedule.isPending ||
      updateSchedule.isPending ||
      deleteSchedule.isPending ||
      runNow.isPending;

   return (
      <Container
         maxWidth={false}
         sx={{ maxWidth: 1024, mx: "auto", px: 3, py: 6 }}
      >
         <Box sx={{ mb: 4 }}>
            <Link
               onClick={(event: React.MouseEvent) =>
                  onClick(`/${environmentName}`, event)
               }
               underline="none"
               sx={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 0.5,
                  cursor: "pointer",
                  color: "text.secondary",
                  fontSize: "0.875rem",
                  mb: 2,
                  "&:hover": { color: "primary.main" },
               }}
            >
               <ArrowBackIcon sx={{ fontSize: 18 }} />
               Back to {environmentName}
            </Link>
            <Stack
               direction="row"
               alignItems="flex-start"
               justifyContent="space-between"
            >
               <Box>
                  <Typography
                     variant="h4"
                     component="h1"
                     sx={{
                        fontWeight: 600,
                        letterSpacing: "-0.025em",
                        mb: 0.5,
                     }}
                  >
                     Schedules
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                     Run package materializations automatically on a cron
                     cadence.
                  </Typography>
               </Box>
               <Stack direction="row" spacing={1} alignItems="center">
                  {/* Manual refresh: the ticker fires schedules server-side, but
                      the list isn't polled, so an automatic fire only shows after
                      a refetch. This avoids a full browser reload. */}
                  <Tooltip title="Refresh">
                     <span>
                        <IconButton
                           onClick={() => invalidateList()}
                           disabled={listQuery.isFetching}
                           aria-label="Refresh schedules"
                        >
                           {listQuery.isFetching ? (
                              <CircularProgress size={20} />
                           ) : (
                              <RefreshIcon />
                           )}
                        </IconButton>
                     </span>
                  </Tooltip>
                  {mutable && (
                     <ScheduleFormDialog
                        mode="create"
                        packageNames={packageNames}
                        isSubmitting={createSchedule.isPending}
                        onSubmit={(values) =>
                           createSchedule.mutateAsync(values)
                        }
                     />
                  )}
               </Stack>
            </Stack>
         </Box>

         {listQuery.isError && (
            <ApiErrorDisplay
               error={listQuery.error}
               context={`${environmentName} > Schedules`}
            />
         )}
         {!listQuery.isSuccess && !listQuery.isError && (
            <Loading text="Loading schedules..." />
         )}
         {listQuery.isSuccess && (
            <SchedulesList
               schedules={schedules}
               mutable={mutable}
               isMutating={isMutating}
               runningScheduleId={watchedRun?.scheduleId}
               packageNames={packageNames}
               onRunNow={(schedule) => runNow.mutate(schedule)}
               onToggleEnabled={(schedule) =>
                  updateSchedule.mutate({
                     id: schedule.id as string,
                     body: { enabled: !schedule.enabled },
                  })
               }
               onEditSubmit={(schedule, values) =>
                  updateSchedule.mutateAsync({
                     id: schedule.id as string,
                     body: toRequest(values),
                  })
               }
               onDelete={(schedule) => deleteSchedule.mutateAsync(schedule)}
            />
         )}

         <Snackbar
            open={notificationMessage !== ""}
            autoHideDuration={6000}
            onClose={() => setNotificationMessage("")}
            message={notificationMessage}
         />
      </Container>
   );
}
