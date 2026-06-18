import {
   encodeResourceUri,
   Schedules,
   useRouterClickHandler,
} from "@malloy-publisher/sdk";
import { useParams } from "react-router-dom";

function SchedulesPage() {
   const { environmentName } = useParams();
   const navigate = useRouterClickHandler();
   if (!environmentName) {
      return (
         <div>
            <h2>Missing environment name</h2>
         </div>
      );
   }
   const resourceUri = encodeResourceUri({ environmentName });
   return <Schedules onClickPackageFile={navigate} resourceUri={resourceUri} />;
}
export default SchedulesPage;
