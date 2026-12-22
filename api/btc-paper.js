import {isAuthorizedRequest,setPrivateResponseHeaders} from "../lib/api-auth.js";
import {scan} from "../lib/btc-paper.js";
export const config={maxDuration:60};
export default async function handler(req,res){
  setPrivateResponseHeaders(res);
  if(!isAuthorizedRequest(req)) return res.status(401).json({ok:false});
  if(req.method!=="POST") return res.status(405).json({ok:false});
  try {return res.json({ok:true,btc:await scan()});}
  catch(error){console.error(error.message);return res.status(503).json({ok:false});}
}
