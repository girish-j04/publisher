import AddIcon from "@mui/icons-material/Add";
import EditIcon from "@mui/icons-material/Edit";
import {
   Box,
   Button,
   Dialog,
   DialogActions,
   DialogContent,
   DialogContentText,
   DialogTitle,
   FormControl,
   FormControlLabel,
   FormGroup,
   IconButton,
   InputLabel,
   MenuItem,
   Select,
   Stack,
   Switch,
   TextField,
   Tooltip,
   Typography,
} from "@mui/material";
import { useState } from "react";
import { Schedule } from "../../client";
import {
   CRON_PRESETS,
   CUSTOM_FREQUENCY,
   frequencyFor,
   previewCron,
} from "./cron";

/**
 * Shape the form collects. The parent maps it to a CreateScheduleRequest or an
 * UpdateScheduleRequest (the wire types differ only in which fields are
 * required), so this single form backs both create and edit.
 */
export interface ScheduleFormValues {
   name: string;
   packageName: string;
   cron: string;
   timezone: string;
   enabled: boolean;
   forceRefresh: boolean;
   autoLoadManifest: boolean;
}

type ScheduleFormDialogProps = {
   mode: "create" | "edit";
   /** Existing schedule when editing; seeds the form. */
   initial?: Schedule;
   /** Package names in the environment, for the target dropdown. */
   packageNames: string[];
   onSubmit: (values: ScheduleFormValues) => Promise<unknown>;
   isSubmitting: boolean;
};

function defaults(initial?: Schedule): ScheduleFormValues {
   return {
      name: initial?.name ?? "",
      packageName: initial?.packageName ?? "",
      cron: initial?.cron ?? "0 2 * * *",
      timezone: initial?.timezone ?? "UTC",
      enabled: initial?.enabled ?? true,
      forceRefresh: initial?.action?.forceRefresh ?? false,
      autoLoadManifest: initial?.action?.autoLoadManifest ?? true,
   };
}

export default function ScheduleFormDialog({
   mode,
   initial,
   packageNames,
   onSubmit,
   isSubmitting,
}: ScheduleFormDialogProps) {
   const [open, setOpen] = useState(false);
   const [values, setValues] = useState<ScheduleFormValues>(defaults(initial));
   // Which frequency-dropdown entry is selected. A preset's cron value, or the
   // CUSTOM sentinel (which reveals the raw cron field). `values.cron` stays the
   // single source of truth that gets submitted either way.
   const [frequency, setFrequency] = useState<string>(
      frequencyFor(defaults(initial).cron),
   );

   const openDialog = () => {
      // Reset to the latest initial each time it opens so an edit always
      // reflects the current server state, not a stale first render.
      const seed = defaults(initial);
      setValues(seed);
      setFrequency(frequencyFor(seed.cron));
      setOpen(true);
   };
   const handleClose = () => setOpen(false);

   const set = <K extends keyof ScheduleFormValues>(
      key: K,
      value: ScheduleFormValues[K],
   ) => setValues((prev) => ({ ...prev, [key]: value }));

   const onFrequencyChange = (value: string) => {
      setFrequency(value);
      // Selecting a preset sets the cron directly; "Custom" keeps whatever's
      // there so the user can edit the raw expression.
      if (value !== CUSTOM_FREQUENCY) {
         set("cron", value);
      }
   };

   const preview = previewCron(values.cron, values.timezone);

   const canSubmit =
      values.name.trim() !== "" &&
      values.packageName.trim() !== "" &&
      values.cron.trim() !== "" &&
      !preview.error;

   const handleSave = async () => {
      try {
         await onSubmit(values);
         setOpen(false);
      } catch {
         // The parent's Snackbar surfaces the error (e.g. a 400 from a bad
         // cron); keep the dialog open so the user can fix and retry.
      }
   };

   const trigger =
      mode === "create" ? (
         <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={openDialog}
            aria-label="New schedule"
         >
            New schedule
         </Button>
      ) : (
         <Tooltip title="Edit schedule">
            <IconButton
               size="small"
               onClick={openDialog}
               aria-label="Edit schedule"
            >
               <EditIcon fontSize="small" />
            </IconButton>
         </Tooltip>
      );

   return (
      <>
         {trigger}
         <Dialog
            open={open}
            onClose={handleClose}
            maxWidth="sm"
            fullWidth
            aria-labelledby="schedule-form-title"
         >
            <DialogTitle id="schedule-form-title">
               {mode === "create" ? "New schedule" : "Edit schedule"}
            </DialogTitle>
            <DialogContent>
               <DialogContentText sx={{ mb: 2 }}>
                  Run a package materialization on a recurring cron cadence.
               </DialogContentText>
               <Stack spacing={2} sx={{ mt: 1 }}>
                  <TextField
                     label="Name"
                     value={values.name}
                     onChange={(e) => set("name", e.target.value)}
                     fullWidth
                     required
                     helperText="Unique within the environment"
                  />
                  <FormControl fullWidth required>
                     <InputLabel id="schedule-package-label">
                        Target package
                     </InputLabel>
                     <Select
                        labelId="schedule-package-label"
                        label="Target package"
                        value={
                           packageNames.includes(values.packageName)
                              ? values.packageName
                              : ""
                        }
                        onChange={(e) => set("packageName", e.target.value)}
                     >
                        {packageNames.map((name) => (
                           <MenuItem key={name} value={name}>
                              {name}
                           </MenuItem>
                        ))}
                     </Select>
                  </FormControl>
                  <FormControl fullWidth>
                     <InputLabel id="schedule-frequency-label">
                        Frequency
                     </InputLabel>
                     <Select
                        labelId="schedule-frequency-label"
                        label="Frequency"
                        value={frequency}
                        onChange={(e) => onFrequencyChange(e.target.value)}
                     >
                        {CRON_PRESETS.map((preset) => (
                           <MenuItem key={preset.cron} value={preset.cron}>
                              {preset.label}
                           </MenuItem>
                        ))}
                        <MenuItem value={CUSTOM_FREQUENCY}>Custom…</MenuItem>
                     </Select>
                  </FormControl>
                  {frequency === CUSTOM_FREQUENCY && (
                     <TextField
                        label="Cron expression"
                        value={values.cron}
                        onChange={(e) => set("cron", e.target.value)}
                        fullWidth
                        required
                        error={Boolean(preview.error)}
                        helperText="5-field cron (minute precision), e.g. 0 2 * * *"
                     />
                  )}
                  {/* Live, plain-English read-out of whatever cron is set. */}
                  <Box
                     sx={{
                        px: 1.5,
                        py: 1,
                        borderRadius: 1,
                        bgcolor: "action.hover",
                     }}
                  >
                     {preview.error ? (
                        <Typography variant="body2" color="error">
                           {preview.error}
                        </Typography>
                     ) : (
                        <>
                           <Typography variant="body2">
                              {preview.description ?? "—"}
                           </Typography>
                           {preview.nextRun && (
                              <Typography
                                 variant="caption"
                                 color="text.secondary"
                              >
                                 Next run: {preview.nextRun} ({values.timezone})
                              </Typography>
                           )}
                        </>
                     )}
                  </Box>
                  <TextField
                     label="Timezone"
                     value={values.timezone}
                     onChange={(e) => set("timezone", e.target.value)}
                     fullWidth
                     helperText="IANA zone, e.g. UTC or America/New_York"
                  />
                  <FormGroup>
                     <FormControlLabel
                        control={
                           <Switch
                              checked={values.enabled}
                              onChange={(e) => set("enabled", e.target.checked)}
                           />
                        }
                        label="Enabled"
                     />
                     <FormControlLabel
                        control={
                           <Switch
                              checked={values.forceRefresh}
                              onChange={(e) =>
                                 set("forceRefresh", e.target.checked)
                              }
                           />
                        }
                        label="Force refresh (rebuild even if unchanged)"
                     />
                     <FormControlLabel
                        control={
                           <Switch
                              checked={values.autoLoadManifest}
                              onChange={(e) =>
                                 set("autoLoadManifest", e.target.checked)
                              }
                           />
                        }
                        label="Auto-load manifest after build"
                     />
                  </FormGroup>
               </Stack>
            </DialogContent>
            <DialogActions>
               <Button onClick={handleClose}>Cancel</Button>
               <Button
                  variant="contained"
                  loading={isSubmitting}
                  disabled={!canSubmit}
                  onClick={handleSave}
               >
                  {mode === "create" ? "Create" : "Save"}
               </Button>
            </DialogActions>
         </Dialog>
      </>
   );
}
