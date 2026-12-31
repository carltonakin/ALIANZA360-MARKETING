import {tagNames} from "./lead-tags.mjs";
import { normalizeProspect } from "./acquisition.mjs";
import { prepareRows, groupNames } from "../lib/prospect-import.mjs";

const reject=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode})};
function id(value) {
  const number=Number(value);
  if(!Number.isSafeInteger(number)||number<=0)reject("Choose a valid configuration, group or prospect.");
  return number;
}
export class ProspectGroups {
  constructor(repository, acquisition) {
    this.repo=repository;
    this.acquisition=acquisition;
  }

  async list(params) {
    const config=id(params.get("configurationId"));
    const group=params.get("group")?id(params.get("group")):0;
    const page=Math.min(100000,id(params.get("page")||1));
    const req=this.repo.request();
    req.input("config",this.repo.sql.BigInt,config);
    req.input("group",this.repo.sql.Int,group);
    req.input("term",this.repo.sql.NVarChar(150),(params.get("q")||"").trim().slice(0,150));
    req.input("offset",this.repo.sql.Int,(page-1)*50);
    const {recordsets:[groups,[totals],results,tags]}=await req.query(`
      SELECT g.GroupId id,g.GroupName name,COUNT(m.ProspectId) members FROM dbo.ProspectGroups g
        LEFT JOIN dbo.ProspectGroupMembers m ON g.GroupId=m.GroupId
        WHERE g.ConfigurationId=@config GROUP BY g.GroupId,g.GroupName ORDER BY g.GroupName;
      SELECT p.AIAcquisitionProspectId id INTO #matched FROM dbo.AIAcquisitionProspects p
        WHERE p.AIAcquisitionConfigurationId=@config
          AND (@term='' OR CHARINDEX(@term,p.CompanyName)>0 OR CHARINDEX(@term,p.Email)>0 OR CHARINDEX(@term,p.Phone)>0 OR CHARINDEX(@term,p.ContactName)>0)
          AND (@group=0 OR EXISTS(SELECT 1 FROM dbo.ProspectGroupMembers m WHERE m.GroupId=@group AND m.ProspectId=p.AIAcquisitionProspectId));
      SELECT COUNT(*) total FROM #matched;
      SELECT p.AIAcquisitionProspectId id,p.CompanyName companyName,p.ContactName contactName,p.Location location,
        p.Email email,p.Phone phone,p.Instagram instagram,p.Website website,p.Source source,p.FitScore fitScore,
        p.Status status,p.ConvertedLeadId convertedLeadId,p.MetadataJson metadata,
        (SELECT LeadId FROM dbo.CrmProspectLink WHERE ProspectId=p.AIAcquisitionProspectId) linkedLeadId,
        (SELECT g.GroupId id,g.GroupName name FROM dbo.ProspectGroups g JOIN dbo.ProspectGroupMembers m ON g.GroupId=m.GroupId
          WHERE m.ProspectId=p.AIAcquisitionProspectId AND g.ConfigurationId=@config ORDER BY g.GroupName FOR JSON PATH) memberships
      FROM dbo.AIAcquisitionProspects p JOIN #matched f ON f.id=p.AIAcquisitionProspectId
        ORDER BY p.DiscoveredAt DESC,p.AIAcquisitionProspectId DESC OFFSET @offset ROWS FETCH NEXT 50 ROWS ONLY;
      SELECT Name name FROM dbo.CrmTags ORDER BY Name;
      DROP TABLE #matched;`);
    return {groups,tags:(tags||[]).map(t=>t.name),total:totals.total,prospects:results.map(({metadata,memberships,...row})=>({
      ...row,id:Number(row.id),metadata:JSON.parse(metadata||"{}"),groups:JSON.parse(memberships||"[]")
    }))};
  }

  async manage(body){
    const config=id(body.configurationId);
    const ids=[...new Set((Array.isArray(body.ids)?body.ids:[]).map(id))];
    const remove=body.action==="remove";
    if(!["create","add","remove"].includes(body.action)||ids.length>1000||(!ids.length&&body.action!=="create"))reject("Select prospects to update.");
    const names=groupNames(body.name);
    if(names.length!==1||/[;,|]/.test(body.name))reject("Enter one group name, up to 80 characters.");
    const request=this.repo.request();
    request.input("config",this.repo.sql.BigInt,config);
    request.input("name",this.repo.sql.NVarChar(80),names[0]);
    request.input("ids",this.repo.sql.NVarChar(this.repo.sql.MAX),JSON.stringify(ids));
    request.input("remove",this.repo.sql.Bit,remove);
    const {recordset:[result]}=await request.query(`
      SET XACT_ABORT ON; BEGIN TRANSACTION;
      DECLARE @group int,@changed int;
      SELECT @group=GroupId FROM dbo.ProspectGroups WITH(UPDLOCK,HOLDLOCK) WHERE ConfigurationId=@config AND GroupName=@name;
      IF @group IS NULL AND @remove=0 AND EXISTS(SELECT 1 FROM dbo.AIAcquisitionConfigurations WHERE AIAcquisitionConfigurationId=@config)
      BEGIN
        INSERT dbo.ProspectGroups(ConfigurationId,GroupName) VALUES(@config,@name);
        SET @group=SCOPE_IDENTITY();
      END;
      SELECT p.AIAcquisitionProspectId id INTO #chosen FROM dbo.AIAcquisitionProspects p
        JOIN OPENJSON(@ids) j ON p.AIAcquisitionProspectId=CONVERT(bigint,j.value)
        WHERE p.AIAcquisitionConfigurationId=@config;
      IF @remove=1
      BEGIN
        DELETE m FROM dbo.ProspectGroupMembers m JOIN #chosen c ON c.id=m.ProspectId WHERE m.GroupId=@group;
        SET @changed=@@ROWCOUNT;
      END
      ELSE
      BEGIN
        INSERT dbo.ProspectGroupMembers(GroupId,ProspectId) SELECT @group,id FROM #chosen c WHERE NOT EXISTS
          (SELECT 1 FROM dbo.ProspectGroupMembers WITH(UPDLOCK,HOLDLOCK) WHERE GroupId=@group AND ProspectId=c.id);
        SET @changed=@@ROWCOUNT;
      END;
      SELECT @group id,@changed changed;
      DROP TABLE #chosen; COMMIT;`);
    if(!result.id)reject("Group or configuration not found.",404);
    return result;
  }

  async importFile(body){
    const config=id(body.configurationId);
    if(!["review","import"].includes(body.action))reject("Review the prospects before importing.");
    const configuration=(await this.acquisition.configurations(config)).find(item=>Number(item.id)===config);
    if(!configuration||["STOPPED","COMPLETED"].includes(configuration.status))reject("Choose a configuration that is not stopped or completed.",409);
    let prepared;
    try {prepared=prepareRows(body.rows,body.groups)}
    catch(error){reject(error.message)}
    const {accepted,issues}=prepared;
    if(!accepted.length)return {issues,results:[],created:0,assigned:0,available:0};
    const rows=accepted.map(row=>({
      ...normalizeProspect(row,{sourceCode:"CSV_IMPORT",configuration}),groups:row.groups,tags:tagNames([...tagNames(body.tags),...row.tags]),line:row.line
    }));
    const csv=configuration.searchSources?.find(source=>source.sourceCode==="CSV_IMPORT"&&source.enabled)?.settings;
    const request=this.repo.request();
    request.input("config",this.repo.sql.BigInt,config);
    request.input("rows",this.repo.sql.NVarChar(this.repo.sql.MAX),JSON.stringify(rows));
    request.input("apply",this.repo.sql.Bit,body.action==="import");
    request.input("sourceLimit",this.repo.sql.Int,Math.min(10000,Math.max(1,Number(csv?.dailyProspectLimit)||10000)));
    request.input("minimum",this.repo.sql.Int,Math.max(configuration.minimumProspectFitScore||0,Number(csv?.minimumFitScore)||0));
    const {recordsets:[outcomes,[counts]]}=await request.execute("dbo.CrmProspectImport");
    const results=outcomes.map((outcome,index)=>({
      ...outcome,companyName:rows[index].companyName,email:rows[index].email,contactName:rows[index].contactName,
      groups:[...rows[index].groups,...rows[index].tags],optedOut:rows[index].optedOut
    }));
    return {...counts,issues,results};
  }
}
