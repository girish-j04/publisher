import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import {
   Button,
   Dialog,
   DialogActions,
   DialogContent,
   DialogContentText,
   DialogTitle,
   IconButton,
   Tooltip,
} from "@mui/material";
import { useState } from "react";
import { Schedule } from "../../client";

type DeleteScheduleDialogProps = {
   schedule: Schedule;
   onConfirm: (schedule: Schedule) => Promise<unknown>;
   isDeleting: boolean;
};

export default function DeleteScheduleDialog({
   schedule,
   onConfirm,
   isDeleting,
}: DeleteScheduleDialogProps) {
   const [open, setOpen] = useState(false);

   const handleDelete = async () => {
      try {
         await onConfirm(schedule);
         setOpen(false);
      } catch {
         // Error surfaced by the caller's Snackbar; keep the dialog open.
      }
   };

   return (
      <>
         <Tooltip title="Delete schedule">
            <IconButton
               size="small"
               onClick={() => setOpen(true)}
               aria-label="Delete schedule"
            >
               <DeleteOutlineIcon fontSize="small" />
            </IconButton>
         </Tooltip>
         <Dialog
            open={open}
            onClose={() => setOpen(false)}
            maxWidth="xs"
            fullWidth
            aria-labelledby="delete-schedule-title"
         >
            <DialogTitle id="delete-schedule-title">
               Delete schedule
            </DialogTitle>
            <DialogContent>
               <DialogContentText>
                  Delete the schedule <strong>{schedule.name}</strong>? This
                  stops all future automatic runs. Materializations it has
                  already produced are not affected.
               </DialogContentText>
            </DialogContent>
            <DialogActions>
               <Button onClick={() => setOpen(false)}>Cancel</Button>
               <Button
                  variant="contained"
                  color="error"
                  loading={isDeleting}
                  onClick={handleDelete}
               >
                  Delete
               </Button>
            </DialogActions>
         </Dialog>
      </>
   );
}
