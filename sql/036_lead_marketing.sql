-- Directory, campaign segmentation and private AI reply queue. No sends on installation.
SET XACT_ABORT ON;
GO
IF OBJECT_ID('dbo.CrmTags','U') IS NULL
 CREATE TABLE dbo.CrmTags(Name nvarchar(80) PRIMARY KEY, Created datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
IF OBJECT_ID('dbo.CrmLeadTags','U') IS NULL
 CREATE TABLE dbo.CrmLeadTags(LeadId bigint NOT NULL REFERENCES dbo.Leads(LeadId) ON DELETE CASCADE,
 Name nvarchar(80) NOT NULL REFERENCES dbo.CrmTags(Name),PRIMARY KEY(LeadId,Name));
IF OBJECT_ID('dbo.CrmEmailReplies','U') IS NULL
BEGIN
 CREATE TABLE dbo.CrmEmailReplies(
  ReplyId bigint IDENTITY PRIMARY KEY, InboundKey nvarchar(400) NOT NULL UNIQUE, LeadId bigint NOT NULL,
  CampaignId int NOT NULL REFERENCES dbo.MarketingEmailCampaigns(CampaignId), Email nvarchar(320) NOT NULL,
  FirstName nvarchar(255), ParentId nvarchar(500), Subject nvarchar(240), Incoming nvarchar(max) NOT NULL,
  Mode varchar(12) NOT NULL, State varchar(16) NOT NULL, Explanation nvarchar(500), Response nvarchar(max),
  ProposedRank int, Provider nvarchar(200), Model nvarchar(255), Token uniqueidentifier NOT NULL UNIQUE DEFAULT NEWID(),
  ProviderId nvarchar(255), Attempts int NOT NULL DEFAULT 0, LeaseUntil datetime2(3), Reviewer nvarchar(128),
  Created datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),Updated datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE UNIQUE INDEX IX_CrmReplyId ON dbo.CrmEmailReplies(ProviderId) WHERE ProviderId IS NOT NULL;
 CREATE INDEX IX_CrmReplyWork ON dbo.CrmEmailReplies(State,LeaseUntil,ReplyId);
END;
GO
CREATE OR ALTER VIEW dbo.CrmLeadDirectory AS
 WITH base AS (
 SELECT l.LeadId id,l.Name name,l.Email email,l.Phone phone,l.Instagram instagram,l.EstimatedValue amount,
 CASE COALESCE(NULLIF(w.FirstSource,''),NULLIF(l.Source,''),'Manual')
 WHEN 'instagram' THEN 'Instagram' WHEN 'AI Aquisition' THEN 'AI Acquisition' WHEN 'CSV_IMPORT' THEN 'Excel / CSV'
 ELSE COALESCE(NULLIF(w.FirstSource,''),NULLIF(l.Source,''),'Manual') END source,l.CreatedAt created,
 ISNULL(l.LeadScore,0) rawScore, t.warm,t.hot,t.veryHot,
 l.LastIntent intent,l.CrmNotes crmNotes,l.Status originalStatus,
 COALESCE(w.OwnerName,l.AssignedSalesperson,'') ownerName,w.NextAction nextAction,w.DueAt dueAt,w.Notes notes,w.Reason reason,
 w.ConvertedAt convertedAt,w.Appointment appointment,w.BookingStatus bookingStatus,w.Zone zone,w.Revision revision,
 w.SeenAt seenAt,w.Changed changed,w.Pinned pinned,
 CASE WHEN l.ConvertedCustomer=1 OR l.Status='Customer' OR w.Reason IS NOT NULL THEN 1 ELSE 0 END customer,
 CASE WHEN l.Status IN ('Lost','Closed','Disqualified','DO_NOT_CONTACT') OR NULLIF(l.LostReason,'') IS NOT NULL
 OR l.ConsentStatus IN ('OPTED_OUT','REVOKED','DENIED','UNSUBSCRIBED','DO_NOT_CONTACT') THEN 1 ELSE 0 END inactive,
 COALESCE(w.SignalRank,0) manualSignal,
 CASE WHEN NOT EXISTS (SELECT 1 FROM dbo.SocialInteractions si WHERE si.LeadId=l.LeadId AND si.Direction='INBOUND'
 AND si.InteractionType IN ('DM','DIRECT_MESSAGE','MESSAGE','COMMENT','STORY_REPLY','REPLY','MENTION') AND NULLIF(si.MessageText,'') IS NOT NULL)
 THEN CASE WHEN l.Status='Hot' THEN 2 WHEN l.Status='Engaged' THEN 1 ELSE 0 END
 WHEN l.LeadScore>=t.veryHot THEN 3 WHEN l.LeadScore>=t.hot OR l.Status='Hot' THEN 2
 WHEN l.LeadScore>=t.warm OR l.Status='Engaged' THEN 1 ELSE 0 END scoreRank
 FROM dbo.Leads l LEFT JOIN dbo.CrmLeadState w ON w.LeadId=l.LeadId CROSS JOIN
 (SELECT MAX(CASE WHEN Temperature='WARM' THEN MinimumScore END) warm,MAX(CASE WHEN Temperature='HOT' THEN MinimumScore END) hot,
 MAX(CASE WHEN Temperature='VERY_HOT' THEN MinimumScore END) veryHot FROM dbo.LeadTemperatureThresholds) t
 ), ranked AS (SELECT *,CASE WHEN manualSignal>scoreRank THEN manualSignal ELSE scoreRank END autoRank FROM base),
 calculated AS (SELECT *,CASE COALESCE(pinned,autoRank)
  WHEN 3 THEN CASE WHEN rawScore>veryHot THEN rawScore ELSE veryHot END
  WHEN 2 THEN CASE WHEN rawScore>=hot AND rawScore<veryHot THEN rawScore ELSE hot END
  WHEN 1 THEN CASE WHEN rawScore>=warm AND rawScore<hot THEN rawScore ELSE warm END
  ELSE CASE WHEN rawScore<warm AND pinned IS NULL THEN rawScore ELSE 0 END END score FROM ranked)
 SELECT *,CASE WHEN customer=1 THEN 'Customer' WHEN score>=warm THEN 'Prospect' ELSE 'Lead' END stage,
 CASE WHEN customer=1 THEN NULL WHEN score>=veryHot THEN 'VERY_HOT' WHEN score>=hot THEN 'HOT'
 WHEN score>=warm THEN 'WARM' ELSE 'COLD' END temperature FROM calculated;
GO
CREATE OR ALTER VIEW dbo.CrmAllTags AS
 SELECT LeadId,CONVERT(nvarchar(128),Name) Name FROM dbo.CrmLeadTags
 UNION SELECT id,CONCAT(N'Source · ',source) FROM dbo.CrmLeadDirectory
 UNION SELECT id,N'Customer' FROM dbo.CrmLeadDirectory WHERE customer=1
 UNION SELECT LeadId,Tag FROM dbo.CrmFlowEvents WHERE Tag IS NOT NULL AND LeadId IS NOT NULL;
GO
CREATE OR ALTER VIEW dbo.CrmTagOptions AS
 SELECT Name FROM dbo.CrmTags UNION SELECT Name FROM dbo.CrmAllTags;
GO
CREATE OR ALTER VIEW dbo.CrmEmailContacts AS
 SELECT d.id,d.name,LOWER(LTRIM(RTRIM(d.email))) email,d.stage,d.source,d.temperature,
 COALESCE(NULLIF(l.FirstName,''),NULLIF(d.name,''),'there') firstName,ISNULL(m.Permission,'Invalid address') permission
 FROM dbo.CrmLeadDirectory d JOIN dbo.Leads l ON l.LeadId=d.id
 LEFT JOIN dbo.MarketingContactDirectory m ON m.Email=LOWER(LTRIM(RTRIM(d.email)))
 WHERE NULLIF(LTRIM(RTRIM(d.email)),'') IS NOT NULL
 UNION ALL
 SELECT NULL,m.Name,m.Email,'Needs review',m.Source,NULL,m.FirstName,m.Permission FROM dbo.MarketingContactDirectory m
 WHERE NOT EXISTS(SELECT 1 FROM dbo.Leads l WHERE LOWER(LTRIM(RTRIM(l.Email)))=m.Email);
GO
CREATE OR ALTER PROCEDURE dbo.CrmImportLeads @data nvarchar(max),@apply bit AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 DECLARE @plan TABLE(line int, outcome nvarchar(60),id bigint,labels nvarchar(max));
 DECLARE @line int,@name nvarchar(255),@company nvarchar(255),@mail nvarchar(320),@phone nvarchar(80),@ig nvarchar(500),
  @facebook nvarchar(500), @x nvarchar(500), @tags nvarchar(max), @deny bit, @id bigint,@n int,@action nvarchar(60),@lock int;
 BEGIN TRANSACTION;
 EXEC @lock=sys.sp_getapplock @Resource='CRM intake',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
 IF @lock<0 THROW 53401,'Lead import is busy. Try again.',1;
 DECLARE newRows CURSOR LOCAL FAST_FORWARD FOR
 SELECT line,COALESCE(NULLIF(contactName,''),companyName,email),companyName,NULLIF(email,''),NULLIF(phone,''),
 NULLIF(REPLACE(instagram,'@',''),''),facebook,x,tags,optedOut
 FROM OPENJSON(@data) WITH(line int,contactName nvarchar(255),companyName nvarchar(255),email nvarchar(320),
  phone nvarchar(80),instagram nvarchar(500),facebook nvarchar(500),x nvarchar(500),tags nvarchar(max) AS JSON,optedOut bit)
 ORDER BY line;
 OPEN newRows;
 FETCH NEXT FROM newRows INTO @line,@name,@company,@mail,@phone,@ig,@facebook,@x,@tags,@deny;
 WHILE @@FETCH_STATUS=0
 BEGIN
  SELECT @id=MIN(l.LeadId),@n=COUNT(*) FROM dbo.Leads l WITH(UPDLOCK,HOLDLOCK)
  WHERE (@mail IS NOT NULL AND LOWER(LTRIM(RTRIM(l.Email)))=@mail)
   OR (@phone IS NOT NULL AND dbo.CrmPhone(l.Phone)=dbo.CrmPhone(@phone))
   OR (@ig IS NOT NULL AND (REPLACE(l.Instagram,'@','')=@ig OR EXISTS(SELECT 1 FROM dbo.SocialAccounts a
     JOIN dbo.SocialPlatforms p ON p.SocialPlatformId=a.SocialPlatformId WHERE a.LeadId=l.LeadId AND p.Code='instagram' AND REPLACE(a.Username,'@','')=@ig)));
  SET @action=CASE WHEN @n>1 OR EXISTS(SELECT 1 FROM dbo.Leads WHERE LeadId=@id AND @mail IS NOT NULL AND NULLIF(Email,'') IS NOT NULL AND Email<>@mail)
   THEN 'Conflict - skipped' WHEN @n=1 THEN 'Existing' ELSE 'New' END;
  IF @action='New' AND @apply=1
  BEGIN
   INSERT dbo.Leads(Name,Company,Email,Phone,Instagram,Facebook,[X],Source,Status,LeadScore,ScoreBand,LeadTemperature,ConsentStatus)
   VALUES(@name,@company,@mail,@phone,@ig,@facebook,@x,N'Excel / CSV','New',0,'COLD','COLD',CASE WHEN @deny=1 THEN 'OPTED_OUT' END);
   SET @id=SCOPE_IDENTITY();
   INSERT dbo.CrmLeadState(LeadId,FirstSource) VALUES(@id,N'Excel / CSV');
  END;
  IF @action='Existing' AND @apply=1
  BEGIN
   UPDATE dbo.Leads SET Email=COALESCE(NULLIF(Email,''),@mail),Phone=COALESCE(NULLIF(Phone,''),@phone),
    ConsentStatus=CASE WHEN @deny=1 THEN 'OPTED_OUT' ELSE ConsentStatus END WHERE LeadId=@id;
   IF @deny=1 UPDATE p SET OptedOut=1,Status='DO_NOT_CONTACT',ConsentStatus='OPTED_OUT',NextContactAt=NULL
     FROM dbo.AIAcquisitionProspects p JOIN dbo.CrmProspectLink x ON x.ProspectId=p.AIAcquisitionProspectId WHERE x.LeadId=@id;
  END;
  INSERT @plan VALUES(@line,@action,@id,@tags);
  FETCH NEXT FROM newRows INTO @line,@name,@company,@mail,@phone,@ig,@facebook,@x,@tags,@deny;
 END;
 CLOSE newRows; DEALLOCATE newRows;
 IF @apply=1
 BEGIN
  SELECT DISTINCT p.id,CONVERT(nvarchar(80),t.value) COLLATE DATABASE_DEFAULT Name INTO #chosenTags
   FROM @plan p CROSS APPLY OPENJSON(p.labels) t WHERE p.outcome IN ('New','Existing');
  INSERT dbo.CrmTags(Name) SELECT DISTINCT Name FROM #chosenTags a WHERE NOT EXISTS
    (SELECT 1 FROM dbo.CrmTags WITH(UPDLOCK,HOLDLOCK) WHERE Name=a.Name);
  INSERT dbo.CrmLeadTags(LeadId,Name) SELECT id,Name FROM #chosenTags a WHERE NOT EXISTS
    (SELECT 1 FROM dbo.CrmLeadTags WITH(UPDLOCK,HOLDLOCK) WHERE LeadId=a.id AND Name=a.Name);
 END;
 COMMIT;
 SELECT line,outcome FROM @plan ORDER BY line;
END;
GO
CREATE OR ALTER FUNCTION dbo.CRMReport_LeadBase()
RETURNS TABLE
AS
RETURN
(
    WITH AccountNames AS
    (
        SELECT sa.LeadId,
            MAX(CASE WHEN sp.Code = N'instagram' THEN NULLIF(sa.Username, N'') END) InstagramUsername,
            MAX(CASE WHEN sp.Code = N'facebook' THEN NULLIF(sa.Username, N'') END) FacebookUsername,
            MAX(CASE WHEN sp.Code = N'x' THEN NULLIF(sa.Username, N'') END) XUsername
        FROM dbo.SocialAccounts sa
        JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId = sa.SocialPlatformId
        WHERE sa.LeadId IS NOT NULL
        GROUP BY sa.LeadId
    ),
    InteractionTotals AS
    (
        SELECT si.LeadId,
            SUM(CASE WHEN UPPER(si.Direction) = N'INBOUND' THEN 1 ELSE 0 END) InboundInteractionCount,
            SUM(CASE WHEN UPPER(si.Direction) = N'OUTBOUND' THEN 1 ELSE 0 END) OutboundInteractionCount,
            SUM(CASE WHEN UPPER(si.InteractionType) IN (N'COMMENT', N'REPLY', N'MENTION', N'STORY_MENTION') THEN 1 ELSE 0 END) CommentCount,
            SUM(CASE WHEN UPPER(si.InteractionType) IN (N'DM', N'DIRECT_MESSAGE', N'STORY_REPLY') THEN 1 ELSE 0 END) DMCount
        FROM dbo.SocialInteractions si
        WHERE si.LeadId IS NOT NULL
        GROUP BY si.LeadId
    ),
    RankedInbound AS
    (
        SELECT si.LeadId, si.Intent,
            ROW_NUMBER() OVER (PARTITION BY si.LeadId ORDER BY si.OccurredAt DESC, si.SocialInteractionId DESC) RowNumber
        FROM dbo.SocialInteractions si
        WHERE si.LeadId IS NOT NULL AND UPPER(si.Direction) = N'INBOUND'
    ),
    RankedLatest AS
    (
        SELECT si.LeadId, si.InteractionType, CONVERT(NVARCHAR(4000), si.MessageText) MessageText,
            si.OccurredAt, sp.Code Platform, cp.CampaignId,
            COALESCE(c.Name, NULLIF(si.CampaignName, N''), NULLIF(si.CampaignExternalId, N'')) Campaign,
            ROW_NUMBER() OVER (PARTITION BY si.LeadId ORDER BY si.OccurredAt DESC, si.SocialInteractionId DESC) RowNumber
        FROM dbo.SocialInteractions si
        LEFT JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId = si.SocialPlatformId
        LEFT JOIN dbo.CampaignPosts cp ON cp.CampaignPostId = si.CampaignPostId
        LEFT JOIN dbo.Campaigns c ON c.CampaignId = cp.CampaignId
        WHERE si.LeadId IS NOT NULL
    )
    SELECT l.LeadId,
        COALESCE(NULLIF(l.DisplayName, N''), NULLIF(l.Name, N''), NULLIF(l.Email, N''), CONCAT(N'Lead #', l.LeadId)) LeadName,
        COALESCE(a.InstagramUsername, NULLIF(l.Instagram, N'')) InstagramUsername,
        COALESCE(a.FacebookUsername, NULLIF(l.Facebook, N'')) FacebookUsername,
        COALESCE(a.XUsername, NULLIF(l.[X], N'')) XUsername,
        CASE
            WHEN NULLIF(l.SocialUsername, N'') IS NOT NULL
             AND l.SocialUsername NOT IN (COALESCE(a.InstagramUsername, l.Instagram, N''), COALESCE(a.FacebookUsername, l.Facebook, N''), COALESCE(a.XUsername, l.[X], N''))
            THEN l.SocialUsername
        END OtherSocialUsernames,
        flow.score LeadScore,
        COALESCE(NULLIF(l.LastIntent, N''), inboundInteraction.Intent, N'OTHER') Intent,
        COALESCE(flow.temperature,'CUSTOMER') ScoreBand,
        COALESCE(NULLIF(l.LastInteractionType, N''), latestInteraction.InteractionType) LastInteraction,
        COALESCE(l.LastInteractionAt, latestInteraction.OccurredAt) LastInteractionDate,
        COALESCE(NULLIF(CONVERT(NVARCHAR(4000), l.LastInteractionText), N''), latestInteraction.MessageText, N'') LatestMessage,
        flow.source Source,
        latestInteraction.Platform,
        latestInteraction.CampaignId,
        latestInteraction.Campaign,
        COALESCE(t.InboundInteractionCount, 0) InboundInteractionCount,
        COALESCE(t.OutboundInteractionCount, 0) OutboundInteractionCount,
        COALESCE(t.CommentCount, 0) CommentCount,
        COALESCE(t.DMCount, 0) DMCount
    FROM dbo.Leads l JOIN dbo.CrmLeadDirectory flow ON flow.id=l.LeadId
    LEFT JOIN AccountNames a ON a.LeadId = l.LeadId
    LEFT JOIN InteractionTotals t ON t.LeadId = l.LeadId
    LEFT JOIN RankedInbound inboundInteraction ON inboundInteraction.LeadId = l.LeadId AND inboundInteraction.RowNumber = 1
    LEFT JOIN RankedLatest latestInteraction ON latestInteraction.LeadId = l.LeadId AND latestInteraction.RowNumber = 1
);
GO

CREATE OR ALTER PROCEDURE dbo.CRMReport_CampaignLeadPerformance
    @ScoreBand NVARCHAR(20) = NULL, @MinScore INT = NULL, @MaxScore INT = NULL, @Intent NVARCHAR(64) = NULL,
    @Platform NVARCHAR(32) = NULL, @Source NVARCHAR(100) = NULL, @CampaignId BIGINT = NULL,
    @StartDate DATETIME2(3) = NULL, @EndDate DATETIME2(3) = NULL, @Search NVARCHAR(255) = NULL,
    @Sort NVARCHAR(40) = N'total_leads_desc', @Page INT = 1, @PageSize INT = 25
AS
BEGIN
    SET NOCOUNT ON;
    ;WITH Attribution AS
    (
        SELECT cp.CampaignId, si.SocialInteractionId, si.LeadId, si.Direction, si.OccurredAt
        FROM dbo.SocialInteractions si JOIN dbo.CampaignPosts cp ON cp.CampaignPostId = si.CampaignPostId
        UNION
        SELECT sc.CampaignId, si.SocialInteractionId, si.LeadId, si.Direction, si.OccurredAt
        FROM dbo.SocialInteractions si JOIN dbo.SocialCampaigns sc ON sc.ExternalCampaignId = si.CampaignExternalId
        WHERE si.CampaignExternalId IS NOT NULL
        UNION
        SELECT c.CampaignId, si.SocialInteractionId, si.LeadId, si.Direction, si.OccurredAt
        FROM dbo.SocialInteractions si JOIN dbo.Campaigns c ON c.Name = si.CampaignName
        WHERE si.CampaignName IS NOT NULL
    ),
    FilteredAttribution AS
    (
        SELECT a.* FROM Attribution a
        JOIN dbo.Leads l ON l.LeadId = a.LeadId
        JOIN dbo.CrmLeadDirectory flow ON flow.id=l.LeadId
        JOIN dbo.Campaigns c ON c.CampaignId = a.CampaignId
        WHERE (@CampaignId IS NULL OR a.CampaignId = @CampaignId)
          AND (@StartDate IS NULL OR a.OccurredAt >= @StartDate) AND (@EndDate IS NULL OR a.OccurredAt <= @EndDate)
          AND (@Platform IS NULL OR LOWER(c.Platform) = @Platform)
          AND (@Source IS NULL OR flow.source = @Source)
          AND (@ScoreBand IS NULL OR COALESCE(flow.temperature,N'CUSTOMER') = UPPER(@ScoreBand))
          AND (@MinScore IS NULL OR flow.score >= @MinScore) AND (@MaxScore IS NULL OR flow.score <= @MaxScore)
          AND (@Intent IS NULL OR UPPER(COALESCE(l.LastIntent, N'OTHER')) = UPPER(@Intent))
          AND (@Search IS NULL OR c.Name LIKE N'%' + @Search + N'%')
    ),
    LeadSet AS (SELECT DISTINCT CampaignId, LeadId FROM FilteredAttribution WHERE LeadId IS NOT NULL),
    LeadMetrics AS
    (
        SELECT ls.CampaignId, COUNT_BIG(*) TotalLeads, CAST(AVG(CAST(flow.score AS DECIMAL(10,2))) AS DECIMAL(10,2)) AverageLeadScore,
            SUM(CASE WHEN flow.temperature IN (N'HOT',N'VERY_HOT') THEN 1 ELSE 0 END) HotLeads,
            SUM(CASE WHEN flow.temperature IN (N'WARM',N'HOT',N'VERY_HOT') THEN 1 ELSE 0 END) QualifiedLeads
        FROM LeadSet ls JOIN dbo.Leads l ON l.LeadId = ls.LeadId
        JOIN dbo.CrmLeadDirectory flow ON flow.id=l.LeadId GROUP BY ls.CampaignId
    ),
    InteractionMetrics AS
    (
        SELECT CampaignId, SUM(CASE WHEN UPPER(Direction) = N'INBOUND' THEN 1 ELSE 0 END) TotalInboundInteractions,
            MAX(OccurredAt) MostRecentLeadActivity
        FROM FilteredAttribution GROUP BY CampaignId
    )
    SELECT c.CampaignId, c.Name Campaign, c.Platform, COALESCE(lm.TotalLeads, 0) TotalLeads,
        COALESCE(lm.AverageLeadScore, 0) AverageLeadScore, COALESCE(lm.HotLeads, 0) HotLeads,
        COALESCE(lm.QualifiedLeads, 0) QualifiedLeads, COALESCE(im.TotalInboundInteractions, 0) TotalInboundInteractions,
        im.MostRecentLeadActivity
    FROM dbo.Campaigns c
    LEFT JOIN LeadMetrics lm ON lm.CampaignId = c.CampaignId
    LEFT JOIN InteractionMetrics im ON im.CampaignId = c.CampaignId
    WHERE (@CampaignId IS NULL OR c.CampaignId = @CampaignId)
      AND (@Platform IS NULL OR LOWER(c.Platform) = @Platform)
      AND (@Search IS NULL OR c.Name LIKE N'%' + @Search + N'%')
    ORDER BY
        CASE WHEN @Sort = N'campaign_asc' THEN c.Name END ASC,
        CASE WHEN @Sort = N'average_score_desc' THEN COALESCE(lm.AverageLeadScore, 0) END DESC,
        CASE WHEN @Sort = N'inbound_desc' THEN COALESCE(im.TotalInboundInteractions, 0) END DESC,
        CASE WHEN @Sort = N'recent_desc' THEN im.MostRecentLeadActivity END DESC,
        COALESCE(lm.TotalLeads, 0) DESC, c.Name ASC;
END;
GO


CREATE OR ALTER PROCEDURE dbo.CrmProspectImport
  @config bigint, @rows nvarchar(max), @apply bit, @sourceLimit int, @minimum int
AS
BEGIN
  SET NOCOUNT ON;
  SET XACT_ABORT ON;
  BEGIN TRANSACTION;
  BEGIN TRY
    DECLARE @capacity int, @available int, @created int=0, @assigned int=0;
    SELECT @capacity=DailyProspectLimit FROM dbo.AIAcquisitionConfigurations WITH (UPDLOCK,HOLDLOCK)
      WHERE AIAcquisitionConfigurationId=@config AND Status NOT IN ('STOPPED','COMPLETED');
    IF @capacity IS NULL THROW 53301, 'Choose an available prospecting configuration.', 1;
    SELECT @available=@capacity-COUNT(*) FROM dbo.AIAcquisitionProspects
      WHERE AIAcquisitionConfigurationId=@config AND DiscoveredAt>=CONVERT(date,SYSUTCDATETIME());
    IF @available>@sourceLimit SET @available=@sourceLimit;
    IF @available<0 SET @available=0;

    CREATE TABLE #staged (
      line int NOT NULL, identityKey char(64) COLLATE DATABASE_DEFAULT, companyName nvarchar(255), contactName nvarchar(255),
      email nvarchar(320) COLLATE DATABASE_DEFAULT, phone nvarchar(80) COLLATE DATABASE_DEFAULT, website nvarchar(2048), industry nvarchar(500),
      location nvarchar(500), whatsAppNumber nvarchar(80), instagram nvarchar(500), facebook nvarchar(500),
      x nvarchar(500), externalSourceId nvarchar(255) COLLATE DATABASE_DEFAULT, sourceUrl nvarchar(2048),
      fitScore int, fitReason nvarchar(1000), status nvarchar(32), optedOut bit, contacts nvarchar(max), groupsJson nvarchar(max),
      ProspectId bigint NULL, outcome nvarchar(50) NULL
    );
    INSERT #staged SELECT j.*, NULL, NULL
    FROM OPENJSON(@rows) WITH (
      line int, identityKey char(64), companyName nvarchar(255), contactName nvarchar(255),
      email nvarchar(320), phone nvarchar(80), website nvarchar(2048), industry nvarchar(500),
      location nvarchar(500), whatsAppNumber nvarchar(80), instagram nvarchar(500), facebook nvarchar(500),
      x nvarchar(500), externalSourceId nvarchar(255), sourceUrl nvarchar(2048), fitScore int, fitReason nvarchar(1000),
      status nvarchar(32), optedOut bit, contacts nvarchar(max) AS JSON, groupsJson nvarchar(max) '$.groups' AS JSON
    ) j;
    UPDATE j SET ProspectId=matched.ProspectId FROM #staged j CROSS APPLY (
      SELECT TOP(1) p.AIAcquisitionProspectId ProspectId
      FROM dbo.AIAcquisitionProspects p WITH(UPDLOCK,HOLDLOCK)
      WHERE p.AIAcquisitionConfigurationId=@config AND (
        p.IdentityKey=j.identityKey OR (NULLIF(j.email,'') IS NOT NULL AND p.Email=j.email)
        OR (NULLIF(j.externalSourceId,'') IS NOT NULL AND p.Source='CSV_IMPORT' AND p.ExternalSourceId=j.externalSourceId)
        OR (NULLIF(j.email,'') IS NULL AND NULLIF(j.phone,'') IS NOT NULL AND p.Phone=j.phone)
      ) ORDER BY CASE WHEN p.Email=j.email THEN 0 ELSE 1 END,p.AIAcquisitionProspectId
    ) matched;
    UPDATE #staged SET outcome='Existing' WHERE ProspectId IS NOT NULL;
    UPDATE #staged SET outcome='Below minimum fit' WHERE ProspectId IS NULL AND fitScore<@minimum;
    ;WITH eligible AS (
      SELECT outcome, ROW_NUMBER() OVER(ORDER BY line) position FROM #staged WHERE outcome IS NULL
    ) UPDATE eligible SET outcome=CASE WHEN position<=@available THEN 'New' ELSE 'Daily limit reached' END;

    IF @apply=1
    BEGIN
      INSERT dbo.AIAcquisitionProspects
        (AIAcquisitionConfigurationId,IdentityKey,CompanyName,ContactName,Email,Phone,Website,Industry,Location,
         WhatsAppNumber,Instagram,Facebook,[X],Source,ExternalSourceId,SourceUrl,FitScore,FitReason,Status,ConsentStatus,OptedOut)
      SELECT @config,identityKey,companyName,NULLIF(contactName,''),NULLIF(email,''),NULLIF(phone,''),NULLIF(website,''),
        NULLIF(industry,''),NULLIF(location,''),NULLIF(whatsAppNumber,''),NULLIF(instagram,''),NULLIF(facebook,''),
        NULLIF(x,''),'CSV_IMPORT',NULLIF(externalSourceId,''),NULLIF(sourceUrl,''),fitScore,fitReason,status,
        CASE WHEN optedOut=1 THEN 'OPTED_OUT' END,optedOut
      FROM #staged WHERE outcome='New';
      SET @created=@@ROWCOUNT;
      UPDATE s SET ProspectId=p.AIAcquisitionProspectId FROM #staged s
        JOIN dbo.AIAcquisitionProspects p ON p.AIAcquisitionConfigurationId=@config AND p.IdentityKey=s.identityKey
        WHERE outcome='New';
      INSERT dbo.AIAcquisitionProspectContacts(AIAcquisitionProspectId,ContactType,ContactValue,SourceName,SourceUrl,Verified)
        SELECT s.ProspectId,c.[type],c.[value],'CSV_IMPORT',NULLIF(s.sourceUrl,''),0 FROM #staged s
        CROSS APPLY OPENJSON(s.contacts) WITH ([type] nvarchar(64),[value] nvarchar(2048)) c WHERE s.outcome='New';
      -- An import may record a refusal but never overturn an existing refusal or subscribe an address.
      UPDATE p SET OptedOut=1,ConsentStatus='OPTED_OUT',Status='DO_NOT_CONTACT',UpdatedAt=SYSUTCDATETIME()
        FROM dbo.AIAcquisitionProspects p JOIN #staged s ON s.ProspectId=p.AIAcquisitionProspectId
        WHERE s.outcome='Existing' AND s.optedOut=1 AND p.OptedOut=0;
      SELECT DISTINCT s.ProspectId,CONVERT(nvarchar(80),g.value) COLLATE DATABASE_DEFAULT GroupName
        INTO #assign FROM #staged s CROSS APPLY OPENJSON(s.groupsJson) g WHERE s.ProspectId IS NOT NULL;
      INSERT dbo.ProspectGroups(ConfigurationId,GroupName)
        SELECT DISTINCT @config,a.GroupName FROM #assign a WHERE NOT EXISTS (
          SELECT 1 FROM dbo.ProspectGroups WITH(UPDLOCK,HOLDLOCK) WHERE ConfigurationId=@config AND GroupName=a.GroupName);
      INSERT dbo.ProspectGroupMembers(GroupId,ProspectId)
        SELECT g.GroupId,a.ProspectId FROM #assign a JOIN dbo.ProspectGroups g
          ON g.ConfigurationId=@config AND g.GroupName=a.GroupName WHERE NOT EXISTS (
          SELECT 1 FROM dbo.ProspectGroupMembers WITH(UPDLOCK,HOLDLOCK) WHERE GroupId=g.GroupId AND ProspectId=a.ProspectId);
      SET @assigned=@@ROWCOUNT;
      DECLARE @intake TABLE(created int, matched int, conflicts int);
      INSERT @intake EXEC dbo.CrmLinkProspects @apply=1;
      SELECT DISTINCT x.LeadId,CONVERT(nvarchar(80),t.value) COLLATE DATABASE_DEFAULT Name INTO #newTags
       FROM OPENJSON(@rows) WITH (line int,tags nvarchar(max) AS JSON) j
       JOIN #staged s ON j.line=s.line JOIN dbo.CrmProspectLink x ON s.ProspectId=x.ProspectId
       CROSS APPLY OPENJSON(j.tags) t WHERE x.LeadId IS NOT NULL;
      INSERT dbo.CrmTags(Name) SELECT DISTINCT Name FROM #newTags n WHERE NOT EXISTS
        (SELECT 1 FROM dbo.CrmTags WITH(UPDLOCK,HOLDLOCK) WHERE Name=n.Name);
      INSERT dbo.CrmLeadTags(LeadId,Name) SELECT LeadId,Name FROM #newTags n WHERE NOT EXISTS
        (SELECT 1 FROM dbo.CrmLeadTags WITH(UPDLOCK,HOLDLOCK) WHERE LeadId=n.LeadId AND Name=n.Name);
    END;
    SELECT line,outcome,fitScore FROM #staged ORDER BY line;
    SELECT @created created,@assigned assigned,@available available;
    COMMIT;
  END TRY
  BEGIN CATCH
    IF XACT_STATE()<>0 ROLLBACK;
    THROW;
  END CATCH
END;
GO

-- Keep the stored social score as evidence. Display the effective score in all lead read paths.
CREATE OR ALTER PROCEDURE dbo.SocialLead_GetRecent
    @Limit INT = 500
AS
BEGIN
    SET NOCOUNT ON;
    SET @Limit = CASE WHEN @Limit < 1 THEN 1 WHEN @Limit > 500 THEN 500 ELSE @Limit END;

    SELECT TOP (@Limit)
        l.LeadId, l.Name, l.FirstName, l.LastName, l.DisplayName, l.Company,
        l.Email, l.Phone, l.Country, l.StateRegion, l.City,
        l.SocialUsername, l.Facebook, l.Instagram, l.[X],
        d.source SourceChannel,
        l.Status, l.EstimatedValue Value, d.score LeadScore, COALESCE(d.temperature,'CUSTOMER') LeadTemperature, COALESCE(d.temperature,'CUSTOMER') ScoreBand,
        l.IntentScore, l.EngagementScore, l.FitScore, l.RecencyScore, l.SourceScore,
        l.ScoreReason, l.LastScoredAt, l.LastIntent, CONVERT(NVARCHAR(4000), l.CrmNotes) CrmNotes,
        l.ProductServiceInterest, CONVERT(NVARCHAR(4000), l.QualificationJson) QualificationJson,
        l.Budget, l.PurchaseTimeline, l.PreferredContactMethod, l.AssignedSalesperson,
        l.ConsentStatus, l.ConvertedCustomer, l.LostReason, l.FirstContactAt, l.LastContactAt,
        l.LastInteractionAt, l.LastInteractionType,
        CONVERT(NVARCHAR(4000), l.LastInteractionText) LastInteractionText,
        l.LastResponseAt, l.LastResponseType,
        CONVERT(NVARCHAR(4000), l.LastResponseText) LastResponseText,
        l.CreatedAt, l.UpdatedAt
    FROM dbo.Leads l JOIN dbo.CrmLeadDirectory d ON d.id=l.LeadId
    ORDER BY l.CreatedAt DESC, l.LeadId DESC;
END;
GO
CREATE OR ALTER PROCEDURE dbo.SocialLead_GetUnified @LeadId BIGINT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT LeadId, Name, FirstName, LastName, DisplayName, Company, Email, Phone, Country, StateRegion, City,
        flowChannel SourceChannel, Status, EstimatedValue Value, flowScore LeadScore, flowBand LeadTemperature, flowBand ScoreBand,
        IntentScore, EngagementScore, FitScore, RecencyScore, SourceScore, ScoreReason, LastScoredAt,
        LastIntent, ProductServiceInterest, QualificationJson, Budget, PurchaseTimeline, PreferredContactMethod,
        AssignedSalesperson, ConsentStatus, CrmNotes, ConvertedCustomer, LostReason, FirstContactAt, LastContactAt,
        LastInteractionAt, LastInteractionType, LastInteractionText, LastResponseAt, LastResponseType,
        LastResponseText, CreatedAt, UpdatedAt
    FROM dbo.Leads CROSS JOIN (SELECT score flowScore,COALESCE(temperature,'CUSTOMER') flowBand,source flowChannel FROM dbo.CrmLeadDirectory WHERE id=@LeadId) flow WHERE LeadId = @LeadId;

    SELECT sa.SocialAccountId, sp.Code Platform, sa.PlatformUserId, sa.Username, sa.DisplayName, sa.ProfileUrl, sa.LastVerifiedAt
    FROM dbo.SocialAccounts sa JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId = sa.SocialPlatformId
    WHERE sa.LeadId = @LeadId ORDER BY sa.SocialAccountId DESC;

    SELECT si.SocialInteractionId, sp.Code Platform, si.ExternalInteractionId, si.ExternalReplyId,
        si.PlatformUserId, si.PlatformPostId, si.PlatformPostId ExternalPostId, si.PlatformConversationId,
        si.InReplyToInteractionId,
        CASE WHEN si.InteractionType IN (N'DIRECT_MESSAGE', N'STORY_REPLY') THEN N'DM' ELSE si.InteractionType END InteractionType,
        si.MessageText, si.OccurredAt, si.Direction, si.Intent, si.IntentConfidence, si.Sentiment, si.ProductService,
        si.CampaignExternalId, si.CampaignPostId, si.CampaignName, si.AdvertisementId, si.LeadFormId, si.SourceType,
        COALESCE(si.ResponseMode, CASE WHEN UPPER(si.Direction) = N'OUTBOUND' THEN N'AI_AUTOMATIC' END) ResponseMode,
        si.SentByUserId, u.Username SentByUsername, si.ResponseStatus,
        COALESCE(si.SentAt, CASE WHEN UPPER(si.Direction) = N'OUTBOUND' AND si.ResponseStatus = N'SENT' THEN si.OccurredAt END) SentAt,
        si.DeliveryError, si.QualificationJson, si.ProcessedAt
    FROM dbo.SocialInteractions si
    JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId = si.SocialPlatformId
    LEFT JOIN dbo.AppUsers u ON u.UserId = si.SentByUserId
    WHERE si.LeadId = @LeadId
    ORDER BY COALESCE(si.SentAt, si.OccurredAt) DESC, si.SocialInteractionId DESC;

    SELECT sc.SocialConversationId, sp.Code Platform, sc.PlatformConversationId, sc.LastMessageAt, sc.Direction,
        sc.ImportantMessage, sc.Status, sc.AssignedCrmUser, sc.ReferenceUrl
    FROM dbo.SocialConversations sc JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId = sc.SocialPlatformId
    WHERE sc.LeadId = @LeadId ORDER BY sc.LastMessageAt DESC, sc.SocialConversationId DESC;

    ;WITH CandidatePairs AS
    (
        SELECT a.LeadActivityId, si.SocialInteractionId,
            COUNT_BIG(*) OVER (PARTITION BY a.LeadActivityId) MatchesPerActivity,
            COUNT_BIG(*) OVER (PARTITION BY si.SocialInteractionId) MatchesPerInteraction
        FROM dbo.LeadActivities a
        JOIN dbo.SocialInteractions si
          ON si.LeadId = a.LeadId
         AND si.InteractionType = a.ActivityType
         AND si.OccurredAt = a.OccurredAt
         AND ISNULL(COALESCE(si.MessageText, si.Intent), N'') = ISNULL(a.Summary, N'')
         AND ISNULL(si.CampaignExternalId, N'') = ISNULL(a.CampaignExternalId, N'')
        WHERE a.LeadId = @LeadId
    ),
    ConfirmedMirrors AS
    (
        SELECT LeadActivityId
        FROM CandidatePairs
        WHERE MatchesPerActivity = 1 AND MatchesPerInteraction = 1
    )
    SELECT a.LeadActivityId, a.ActivityType, a.Summary, a.SourceReference, a.CampaignExternalId, a.OccurredAt
    FROM dbo.LeadActivities a
    LEFT JOIN ConfirmedMirrors mirror ON mirror.LeadActivityId = a.LeadActivityId
    WHERE a.LeadId = @LeadId AND mirror.LeadActivityId IS NULL
    ORDER BY a.OccurredAt DESC, a.LeadActivityId DESC;

    SELECT OpportunityId, CampaignId, Name, Stage, EstimatedValue, Status, CreatedAt, UpdatedAt
    FROM dbo.Opportunities WHERE LeadId = @LeadId ORDER BY UpdatedAt DESC, OpportunityId DESC;
    SELECT QuoteId, OpportunityId, Amount, Status, IssuedAt
    FROM dbo.Quotes WHERE LeadId = @LeadId ORDER BY IssuedAt DESC, QuoteId DESC;
    SELECT AppointmentId, ScheduledAt, Status, AssignedCrmUser, Notes, CreatedAt
    FROM dbo.Appointments WHERE LeadId = @LeadId ORDER BY ScheduledAt DESC, AppointmentId DESC;
    SELECT CustomerConversionId, CustomerId, CampaignId, ConversionType, Value, ConvertedAt
    FROM dbo.CustomerConversions WHERE LeadId = @LeadId ORDER BY ConvertedAt DESC, CustomerConversionId DESC;
END;
GO
CREATE OR ALTER PROCEDURE dbo.LeadScore_Recalculate
    @LeadId BIGINT,
    @ScoredAt DATETIME2(3) = NULL,
    @ReturnResult BIT = 1
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM dbo.Leads WHERE LeadId = @LeadId) RETURN;

    SET @ScoredAt = COALESCE(@ScoredAt, SYSUTCDATETIME());
    DECLARE @IntentRaw DECIMAL(19,4) = 0, @EngagementRaw DECIMAL(19,4) = 0;
    DECLARE @IntentScore INT = 0, @EngagementScore INT = 0, @FitScore INT = 0;
    DECLARE @RecencyScore INT = 0, @SourceScore INT = 0, @LeadScore INT = 0;
    DECLARE @Band NVARCHAR(20) = N'COLD', @Reason NVARCHAR(1000), @InteractionCount INT = 0;
    DECLARE @LastInteractionAt DATETIME2(3), @LastInteractionType NVARCHAR(64), @LastInteractionText NVARCHAR(MAX);
    DECLARE @LastResponseAt DATETIME2(3), @LastResponseType NVARCHAR(64), @LastResponseText NVARCHAR(MAX);
    DECLARE @LatestIntent NVARCHAR(64), @LatestAgeDays INT;

    ;WITH Meaningful AS
    (
        SELECT si.InteractionType, si.Intent, si.IntentConfidence, si.OccurredAt,
            CASE WHEN DATEDIFF(DAY, si.OccurredAt, @ScoredAt) < 0 THEN 0 ELSE DATEDIFF(DAY, si.OccurredAt, @ScoredAt) END AS AgeDays,
            CASE
                WHEN si.Intent = N'PURCHASE_INTENT' THEN 18
                WHEN si.Intent IN (N'QUOTE_REQUEST', N'DEMO_REQUEST', N'APPOINTMENT_REQUEST') THEN 16
                WHEN si.Intent IN (N'PRICE_REQUEST', N'AVAILABILITY_REQUEST', N'CALL_REQUEST') THEN 12
                WHEN si.Intent IN (N'INFORMATION_REQUEST', N'PRODUCT_QUESTION', N'LOCATION_REQUEST', N'INSTALLATION_REQUEST', N'CUSTOMIZATION_REQUEST') THEN 8
                ELSE 2
            END AS IntentPoints,
            CASE WHEN si.InteractionType IN (N'DM', N'DIRECT_MESSAGE', N'STORY_REPLY') THEN 5 ELSE 3 END AS EngagementPoints
        FROM dbo.SocialInteractions si
        WHERE si.LeadId = @LeadId
          AND UPPER(si.Direction) = N'INBOUND'
          AND si.InteractionType IN (N'COMMENT', N'REPLY', N'MENTION', N'STORY_MENTION', N'DM', N'DIRECT_MESSAGE', N'STORY_REPLY', N'LEAD_FORM_SUBMISSION')
    ), Weighted AS
    (
        SELECT *, CASE
            WHEN AgeDays <= 7 THEN CAST(1.00 AS DECIMAL(5,2))
            WHEN AgeDays <= 30 THEN CAST(0.75 AS DECIMAL(5,2))
            WHEN AgeDays <= 90 THEN CAST(0.40 AS DECIMAL(5,2))
            ELSE CAST(0.10 AS DECIMAL(5,2))
        END AS RecencyWeight
        FROM Meaningful
    )
    SELECT @IntentRaw = COALESCE(SUM(IntentPoints * RecencyWeight * COALESCE(IntentConfidence, 1)), 0),
           @EngagementRaw = COALESCE(SUM(EngagementPoints * RecencyWeight), 0),
           @InteractionCount = COUNT(*)
    FROM Weighted;

    SET @IntentScore = CASE WHEN ROUND(@IntentRaw, 0) > 35 THEN 35 ELSE CONVERT(INT, ROUND(@IntentRaw, 0)) END;
    SET @EngagementScore = CASE WHEN ROUND(@EngagementRaw, 0) > 20 THEN 20 ELSE CONVERT(INT, ROUND(@EngagementRaw, 0)) END;

    SELECT @FitScore =
        CASE WHEN NULLIF(LTRIM(RTRIM(Email)), N'') IS NOT NULL THEN 3 ELSE 0 END +
        CASE WHEN NULLIF(LTRIM(RTRIM(Phone)), N'') IS NOT NULL THEN 4 ELSE 0 END +
        CASE WHEN NULLIF(LTRIM(RTRIM(ProductServiceInterest)), N'') IS NOT NULL OR JSON_VALUE(QualificationJson, '$.productService') IS NOT NULL THEN 3 ELSE 0 END +
        CASE WHEN Budget IS NOT NULL OR TRY_CONVERT(DECIMAL(19,4), JSON_VALUE(QualificationJson, '$.budget')) IS NOT NULL THEN 2 ELSE 0 END +
        CASE WHEN NULLIF(LTRIM(RTRIM(PurchaseTimeline)), N'') IS NOT NULL OR JSON_VALUE(QualificationJson, '$.purchaseTimeline') IS NOT NULL THEN 2 ELSE 0 END +
        CASE WHEN JSON_VALUE(QualificationJson, '$.decisionMaker') IN (N'true', N'1') THEN 1 ELSE 0 END
    FROM dbo.Leads WHERE LeadId = @LeadId;
    SET @FitScore = CASE WHEN @FitScore > 15 THEN 15 ELSE COALESCE(@FitScore, 0) END;

    SELECT TOP (1)
        @LastInteractionAt = si.OccurredAt,
        @LastInteractionType = CASE WHEN si.InteractionType IN (N'DIRECT_MESSAGE', N'STORY_REPLY') THEN N'DM' ELSE si.InteractionType END,
        @LastInteractionText = si.MessageText,
        @LatestIntent = si.Intent
    FROM dbo.SocialInteractions si
    WHERE si.LeadId = @LeadId AND UPPER(si.Direction) = N'INBOUND'
      AND si.InteractionType IN (N'COMMENT', N'REPLY', N'MENTION', N'STORY_MENTION', N'DM', N'DIRECT_MESSAGE', N'STORY_REPLY', N'LEAD_FORM_SUBMISSION')
    ORDER BY si.OccurredAt DESC, si.SocialInteractionId DESC;

    SELECT TOP (1)
        @LastResponseAt = si.OccurredAt,
        @LastResponseType = CASE WHEN si.InteractionType IN (N'DIRECT_MESSAGE', N'STORY_REPLY') THEN N'DM' ELSE si.InteractionType END,
        @LastResponseText = si.MessageText
    FROM dbo.SocialInteractions si
    WHERE si.LeadId = @LeadId AND UPPER(si.Direction) = N'OUTBOUND'
      AND si.InteractionType IN (N'COMMENT', N'REPLY', N'MENTION', N'STORY_MENTION', N'DM', N'DIRECT_MESSAGE', N'STORY_REPLY')
    ORDER BY si.OccurredAt DESC, si.SocialInteractionId DESC;

    IF @LastInteractionAt IS NOT NULL
    BEGIN
        SET @LatestAgeDays = CASE WHEN DATEDIFF(DAY, @LastInteractionAt, @ScoredAt) < 0 THEN 0 ELSE DATEDIFF(DAY, @LastInteractionAt, @ScoredAt) END;
        SET @RecencyScore = CASE WHEN @LatestAgeDays <= 1 THEN 15 WHEN @LatestAgeDays <= 7 THEN 12 WHEN @LatestAgeDays <= 30 THEN 8 WHEN @LatestAgeDays <= 90 THEN 4 ELSE 1 END;
    END;

    SELECT @SourceScore = COALESCE(MAX(CASE
        WHEN si.LeadFormId IS NOT NULL THEN 15
        WHEN si.SourceType = N'PAID' OR si.AdvertisementId IS NOT NULL THEN 12
        WHEN si.CampaignExternalId IS NOT NULL OR si.CampaignName IS NOT NULL THEN 8
        ELSE 5
    END), 0)
    FROM dbo.SocialInteractions si
    WHERE si.LeadId = @LeadId AND UPPER(si.Direction) = N'INBOUND'
      AND si.InteractionType IN (N'COMMENT', N'REPLY', N'MENTION', N'STORY_MENTION', N'DM', N'DIRECT_MESSAGE', N'STORY_REPLY', N'LEAD_FORM_SUBMISSION');

    SET @LeadScore = @IntentScore + @EngagementScore + @FitScore + @RecencyScore + @SourceScore;
    SET @LeadScore = CASE WHEN @LeadScore > 100 THEN 100 WHEN @LeadScore < 0 THEN 0 ELSE @LeadScore END;
    SELECT @Band = CASE WHEN @LeadScore>=MAX(CASE WHEN Temperature='VERY_HOT' THEN MinimumScore END) THEN 'VERY_HOT'
        WHEN @LeadScore>=MAX(CASE WHEN Temperature='HOT' THEN MinimumScore END) THEN 'HOT'
        WHEN @LeadScore>=MAX(CASE WHEN Temperature='WARM' THEN MinimumScore END) THEN 'WARM' ELSE 'COLD' END
    FROM dbo.LeadTemperatureThresholds;
    SET @Reason = CASE WHEN @InteractionCount = 0
        THEN CONCAT(N'Intent 0/35; engagement 0/20; fit ', @FitScore, N'/15; recency 0/15; source 0/15. No meaningful inbound interaction history.')
        ELSE CONCAT(N'Intent ', @IntentScore, N'/35; engagement ', @EngagementScore, N'/20 across ', @InteractionCount,
            N' inbound interaction', CASE WHEN @InteractionCount = 1 THEN N'' ELSE N's' END,
            N'; fit ', @FitScore, N'/15; recency ', @RecencyScore, N'/15 (', @LatestAgeDays,
            N' day', CASE WHEN @LatestAgeDays = 1 THEN N'' ELSE N's' END, N'); source ', @SourceScore, N'/15.') END;

    UPDATE dbo.Leads
    SET LeadScore = @LeadScore, LeadTemperature = @Band, ScoreBand = @Band,
        IntentScore = @IntentScore, EngagementScore = @EngagementScore, FitScore = @FitScore,
        RecencyScore = @RecencyScore, SourceScore = @SourceScore, ScoreReason = @Reason,
        LastScoredAt = @ScoredAt, LastIntent = COALESCE(@LatestIntent, LastIntent),
        LastInteractionAt = @LastInteractionAt, LastInteractionType = @LastInteractionType,
        LastInteractionText = @LastInteractionText, LastResponseAt = @LastResponseAt,
        LastResponseType = @LastResponseType, LastResponseText = @LastResponseText,
        LastContactAt = CASE WHEN @LastInteractionAt IS NOT NULL AND (LastContactAt IS NULL OR @LastInteractionAt > LastContactAt) THEN @LastInteractionAt ELSE LastContactAt END,
        UpdatedAt = SYSUTCDATETIME()
    WHERE LeadId = @LeadId;

    -- A manual selection takes precedence over automatic rescoring.
    UPDATE l SET ScoreBand=d.temperature,LeadTemperature=d.temperature
    FROM dbo.Leads l JOIN dbo.CrmLeadDirectory d ON d.id=l.LeadId WHERE d.id=@LeadId AND d.customer=0;
    IF @ReturnResult = 1
        SELECT l.LeadId, d.score LeadScore, COALESCE(d.temperature,'CUSTOMER') ScoreBand, l.IntentScore, l.EngagementScore,
            l.FitScore, l.RecencyScore, l.SourceScore, l.ScoreReason, l.LastScoredAt,
            CAST(CASE WHEN d.stage='Prospect' AND d.inactive=0 THEN 1 ELSE 0 END AS BIT) Qualified
        FROM dbo.Leads l JOIN dbo.CrmLeadDirectory d ON d.id=l.LeadId WHERE l.LeadId=@LeadId;
END;
GO
