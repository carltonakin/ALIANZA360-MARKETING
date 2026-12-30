// Historical series are bucketed by UTC calendar day, independently of the server timezone.
export function summarize(days, series, pipeline, messages, page, today) {
  const daily = Array(days*2).fill(0);
  const stages = { New:0, Engaged:0, Hot:0, Registered:0, Customer:0 };
  for (const row of series) {
    const index = daily.length - 1 - row.age;
    if (index<0 || index>=daily.length) continue;
    daily[index] += Number(row.n);
    if(index>=days) {
      const stage = Object.keys(stages).find(key=>key.toLowerCase()===String(row.stage).toLowerCase()) || "Other";
      stages[stage]=(stages[stage]||0)+Number(row.n);
    }
  }
  return { days, today, current:daily.slice(days), previous:daily.slice(0,days), stages,
    openValue:Number(pipeline.openValue||0), openCount:Number(pipeline.openCount||0),
    active:Number(pipeline.active||0), scheduled:Number(pipeline.scheduled||0),
    waiting:Number(pipeline.waiting||0), page, messages };
}

export async function dashboardSummary(repo, params, now=new Date()) {
  const days = [7,14,28,90].includes(Number(params.get("days"))) ? Number(params.get("days")) : 28;
  const page = Math.min(100000,Math.max(1,Math.floor(Number(params.get("page"))||1)));
  const today = now.toISOString().slice(0,10);
  const query=repo.request();
  query.input("today",repo.sql.Date, new Date(today));
  query.input("span",repo.sql.Int, days*2);
  query.input("skip",repo.sql.Int,(page-1)*10);
  const {recordsets:[series,[pipeline],messages]}=await query.query(`
    SELECT DATEDIFF(day,CreatedAt,@today) age,
      CASE WHEN ConvertedCustomer=1 THEN 'Customer' ELSE Status END stage, COUNT(*) n
    FROM dbo.Leads WHERE CreatedAt>=DATEADD(day,1-@span,@today) AND CreatedAt<DATEADD(day,1,@today)
    GROUP BY DATEDIFF(day,CreatedAt,@today),CASE WHEN ConvertedCustomer=1 THEN 'Customer' ELSE Status END;

    ;WITH ranked AS (
      SELECT si.LeadId,si.SocialPlatformId,si.SocialInteractionId,si.OccurredAt,si.Direction,si.InteractionType,
        ROW_NUMBER() OVER (PARTITION BY si.LeadId,si.SocialPlatformId
          ORDER BY COALESCE(si.SentAt,si.OccurredAt) DESC,si.SocialInteractionId DESC) rn
      FROM dbo.SocialInteractions si
      WHERE si.LeadId IS NOT NULL AND (si.Direction='INBOUND' OR (si.Direction='OUTBOUND' AND si.ResponseStatus IN ('SENT','PENDING')))
        AND si.InteractionType IN ('COMMENT','REPLY','DM','DIRECT_MESSAGE','STORY_REPLY','MESSAGE','MENTION')
    )
    SELECT r.SocialInteractionId,r.LeadId,r.OccurredAt,r.SocialPlatformId,r.InteractionType
    INTO #waiting FROM ranked r JOIN dbo.Leads l ON l.LeadId=r.LeadId
    WHERE r.rn=1 AND r.Direction='INBOUND'
      AND NOT EXISTS (SELECT 1 FROM dbo.SocialInteractions sent WHERE sent.InReplyToInteractionId=r.SocialInteractionId AND sent.ResponseStatus IN ('PENDING','SENT') AND sent.Direction='OUTBOUND');

    SELECT SUM(COALESCE(EstimatedValue,0)) openValue, COUNT(*) openCount,
      (SELECT COUNT(*) FROM dbo.Campaigns WHERE Mode='production') active,
      (SELECT COUNT(DISTINCT CampaignId) FROM dbo.CampaignPosts WHERE PostStatus IN ('SCHEDULED','QUEUED') AND IsActive=1) scheduled,
      (SELECT COUNT(*) FROM #waiting) waiting
    FROM dbo.Leads WHERE COALESCE(ConvertedCustomer,0)=0 AND COALESCE(Status,'New') NOT IN ('Customer','Lost','Closed','Disqualified') AND NULLIF(LostReason,'') IS NULL;

    SELECT w.LeadId id, COALESCE(NULLIF(l.Name,''), NULLIF(l.DisplayName,''),'Lead') name,
      COALESCE(sp.Code,l.Source,'Social') source, w.OccurredAt received, w.InteractionType kind,
      CONVERT(nvarchar(350),si.MessageText) message, w.SocialInteractionId interactionId
    FROM #waiting w JOIN dbo.Leads l ON l.LeadId=w.LeadId
    JOIN dbo.SocialInteractions si ON si.SocialInteractionId=w.SocialInteractionId
    LEFT JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId=w.SocialPlatformId
    ORDER BY w.OccurredAt,w.SocialInteractionId OFFSET @skip ROWS FETCH NEXT 10 ROWS ONLY;
    DROP TABLE #waiting;
  `);
  return summarize(days,series,pipeline,messages,page,today);
}
