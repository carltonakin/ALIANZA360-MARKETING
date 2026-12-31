SET XACT_ABORT ON;
GO
IF OBJECT_ID('dbo.CrmFlowStart','U') IS NULL
BEGIN
 CREATE TABLE dbo.CrmFlowStart (Started datetime2(3) NOT NULL, SocialId bigint NOT NULL, ConversationId bigint NOT NULL);
 INSERT dbo.CrmFlowStart SELECT SYSUTCDATETIME(),ISNULL((SELECT MAX(SocialInteractionId) FROM dbo.SocialInteractions),0),
 ISNULL((SELECT MAX(AIAcquisitionConversationId) FROM dbo.AIAcquisitionConversations),0);
END;
IF OBJECT_ID('dbo.CrmLeadState','U') IS NULL
 CREATE TABLE dbo.CrmLeadState (
 LeadId bigint PRIMARY KEY REFERENCES dbo.Leads(LeadId) ON DELETE CASCADE,
 FirstSource nvarchar(100), SignalRank int NOT NULL DEFAULT 0, Pinned int, OwnerName nvarchar(128),
 NextAction nvarchar(300), DueAt datetime2(3), Notes nvarchar(4000), LastEdit datetime2(3),
 Reason nvarchar(150), ConvertedAt datetime2(3), PriorStatus nvarchar(50), PriorPin int, PriorRank int,
 BookingId nvarchar(500), BookingStatus nvarchar(40), Appointment datetime2(3), Zone nvarchar(100), BookingUpdated datetime2(3),
 SeenAt datetime2(3), Changed datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(), Revision int NOT NULL DEFAULT 0);
IF OBJECT_ID('dbo.CrmProspectLink','U') IS NULL
BEGIN
 CREATE TABLE dbo.CrmProspectLink(ProspectId bigint PRIMARY KEY REFERENCES dbo.AIAcquisitionProspects(AIAcquisitionProspectId) ON DELETE CASCADE,
 LeadId bigint NULL REFERENCES dbo.Leads(LeadId) ON DELETE CASCADE, SuspendedStatus nvarchar(80), LinkedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE INDEX IX_CrmProspectLink ON dbo.CrmProspectLink(LeadId);
END;
IF OBJECT_ID('dbo.CrmFlowEvents','U') IS NULL
BEGIN
 CREATE TABLE dbo.CrmFlowEvents(
 EventId bigint IDENTITY PRIMARY KEY, EventKey nvarchar(400) NOT NULL UNIQUE, LeadId bigint NULL,
 Channel nvarchar(40) NOT NULL, Kind nvarchar(70) NOT NULL, Detail nvarchar(max), Evidence nvarchar(max), Actor nvarchar(128),
 Tag nvarchar(80), BeforeState nvarchar(70), AfterState nvarchar(70), Converted bit NOT NULL DEFAULT 0,
 ReviewStatus varchar(20), ProviderId nvarchar(255), CampaignId int, Email nvarchar(320), IsHelp bit NOT NULL DEFAULT 0,
 Happened datetime2(3) NOT NULL, Recorded datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE INDEX IX_CrmFlowLead ON dbo.CrmFlowEvents(LeadId,Happened DESC);
 CREATE INDEX IX_CrmFlowCampaign ON dbo.CrmFlowEvents(CampaignId,Kind);
END;
IF OBJECT_ID('dbo.CrmHelpQueue','U') IS NULL
BEGIN
 CREATE TABLE dbo.CrmHelpQueue(
 OriginalId nvarchar(255) PRIMARY KEY, LeadId bigint NOT NULL, CampaignId int, Email nvarchar(320) NOT NULL,
 FirstName nvarchar(255), ContentJson nvarchar(max) NOT NULL, Token uniqueidentifier NOT NULL DEFAULT NEWID() UNIQUE,
 ProviderId nvarchar(255), State varchar(16) NOT NULL, Reason nvarchar(255), Attempts int NOT NULL DEFAULT 0,
 Created datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(), NextAttempt datetime2(3), Updated datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE UNIQUE INDEX UX_CrmHelpProvider ON dbo.CrmHelpQueue(ProviderId) WHERE ProviderId IS NOT NULL;
END;
GO
CREATE OR ALTER FUNCTION dbo.CrmPhone(@value nvarchar(100)) RETURNS nvarchar(100) AS
BEGIN
 DECLARE @n nvarchar(100)=REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(@value,' ',''),'-',''),'(',''),')',''),'+',''),'.',''),CHAR(9),'');
 RETURN CASE WHEN LEN(@n)>=7 AND @n NOT LIKE '%[^0-9]%' THEN @n END;
END;
GO
CREATE OR ALTER VIEW dbo.CrmLeadDirectory AS
 WITH base AS (
 SELECT l.LeadId id,l.Name name,l.Email email,l.Phone phone,l.Instagram instagram,l.EstimatedValue amount,
 COALESCE(NULLIF(w.FirstSource,''),NULLIF(l.Source,''),'Manual') source,l.CreatedAt created,l.LeadScore score,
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
 ), ranked AS (SELECT *,CASE WHEN manualSignal>scoreRank THEN manualSignal ELSE scoreRank END autoRank FROM base)
 SELECT *,CASE WHEN customer=1 THEN 'Customer' WHEN COALESCE(pinned,autoRank)>0 THEN 'Prospect' ELSE 'Lead' END stage,
 CASE WHEN customer=1 THEN NULL ELSE CHOOSE(COALESCE(pinned,autoRank)+1,'COLD','WARM','HOT','VERY_HOT') END temperature
 FROM ranked;
GO
CREATE OR ALTER PROCEDURE dbo.CrmLinkProspects @apply bit=0 AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 BEGIN TRANSACTION;
 DECLARE @locked int;
 EXEC @locked=sys.sp_getapplock @Resource='CRM intake',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
 IF @locked<0 THROW 53400,'Intake is busy. Try again.',1;
 DECLARE @id bigint,@email nvarchar(320),@phone nvarchar(80),@ig nvarchar(500),@known bigint,@lead bigint,@matches int,
 @created int=0,@existing int=0,@review int=0;
 DECLARE incoming CURSOR LOCAL FAST_FORWARD FOR SELECT p.AIAcquisitionProspectId,NULLIF(LOWER(LTRIM(RTRIM(p.Email))),''),
 dbo.CrmPhone(p.Phone),NULLIF(LOWER(REPLACE(LTRIM(RTRIM(p.Instagram)),'@','')),''),COALESCE(p.ConvertedLeadId,CASE WHEN p.Source IN ('LANDING_PAGE','EXISTING_CRM','INACTIVE_LEADS','INSTAGRAM_INBOUND','FACEBOOK_INBOUND') AND p.ExternalSourceId LIKE 'lead:%' THEN TRY_CONVERT(bigint,SUBSTRING(p.ExternalSourceId,6,250)) END,
 TRY_CONVERT(bigint,JSON_VALUE(CASE WHEN ISJSON(p.MetadataJson)=1 THEN p.MetadataJson END,'$.existingLeadId')))
 FROM dbo.AIAcquisitionProspects p WHERE NOT EXISTS(SELECT 1 FROM dbo.CrmProspectLink WHERE ProspectId=p.AIAcquisitionProspectId)
 ORDER BY p.AIAcquisitionProspectId;
 OPEN incoming;
 FETCH NEXT FROM incoming INTO @id,@email,@phone,@ig,@known;
 WHILE @@FETCH_STATUS=0
 BEGIN
  SET @lead=NULL;
  SELECT @matches=COUNT(*),@lead=MIN(l.LeadId) FROM dbo.Leads l WITH(UPDLOCK,HOLDLOCK)
  WHERE l.LeadId=@known OR (@email IS NOT NULL AND LOWER(LTRIM(RTRIM(l.Email)))=@email)
   OR (@phone IS NOT NULL AND dbo.CrmPhone(l.Phone)=@phone)
   OR (@ig IS NOT NULL AND (LOWER(REPLACE(l.Instagram,'@',''))=@ig OR EXISTS(SELECT 1 FROM dbo.SocialAccounts a JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId=a.SocialPlatformId
    WHERE a.LeadId=l.LeadId AND sp.Code='instagram' AND LOWER(REPLACE(a.Username,'@',''))=@ig)));
  IF @matches>1 OR (@matches=1 AND @email IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.Leads WHERE LeadId=@lead AND NULLIF(Email,'') IS NOT NULL AND LOWER(Email)<>@email))
  BEGIN
   SET @review+=1; SET @lead=NULL;
   IF @apply=1 INSERT dbo.CrmFlowEvents(EventKey,Channel,Kind,Detail,ReviewStatus,Email,Happened)
    SELECT CONCAT('match:',@id),'Acquisition','Identity conflict',CONCAT(CompanyName,' · ',ContactName,' · ',Email,' · ',Phone,' · ',Instagram),'Pending',Email,SYSUTCDATETIME()
    FROM dbo.AIAcquisitionProspects WHERE AIAcquisitionProspectId=@id;
  END
  ELSE IF @lead IS NULL
  BEGIN
   SET @created+=1;
   IF @apply=1
   BEGIN
    INSERT dbo.Leads(Name,Email,Phone,Instagram,Facebook,[X],Company,Source,Status,ConsentStatus,CreatedAt)
    SELECT LEFT(COALESCE(NULLIF(ContactName,''),CompanyName),255),@email,Phone,Instagram,Facebook,[X],LEFT(CompanyName,255),
     CASE WHEN Source='CSV_IMPORT' THEN 'Excel / CSV' ELSE 'AI Acquisition' END,'New',
     CASE WHEN OptedOut=1 OR Status='DO_NOT_CONTACT' OR ConsentStatus IN ('DENIED','REVOKED','OPTED_OUT','UNSUBSCRIBED') THEN 'OPTED_OUT' END,DiscoveredAt
    FROM dbo.AIAcquisitionProspects WHERE AIAcquisitionProspectId=@id;
    SET @lead=SCOPE_IDENTITY();
   END;
  END
  ELSE
  BEGIN
   SET @existing+=1;
   IF @apply=1 UPDATE l SET Email=COALESCE(NULLIF(l.Email,''),@email), Phone=COALESCE(NULLIF(l.Phone,''),p.Phone),
    Instagram=COALESCE(NULLIF(l.Instagram,''),p.Instagram),
    ConsentStatus=CASE WHEN p.OptedOut=1 OR p.Status='DO_NOT_CONTACT' OR p.ConsentStatus IN ('DENIED','REVOKED','OPTED_OUT','UNSUBSCRIBED')
      THEN 'OPTED_OUT' ELSE l.ConsentStatus END
    FROM dbo.Leads l JOIN dbo.AIAcquisitionProspects p ON p.AIAcquisitionProspectId=@id WHERE l.LeadId=@lead;
  END;
  IF @apply=1 INSERT dbo.CrmProspectLink(ProspectId,LeadId) VALUES(@id,@lead);
  FETCH NEXT FROM incoming INTO @id,@email,@phone,@ig,@known;
 END;
 CLOSE incoming; DEALLOCATE incoming;
 IF @apply=1
 BEGIN
  INSERT dbo.CrmLeadState(LeadId,FirstSource)
   SELECT l.LeadId,ISNULL(l.Source,'Manual') FROM dbo.Leads l WHERE NOT EXISTS (SELECT 1 FROM dbo.CrmLeadState w WITH(UPDLOCK,HOLDLOCK) WHERE w.LeadId=l.LeadId);
  UPDATE l SET ScoreBand=d.temperature,LeadTemperature=d.temperature FROM dbo.Leads l JOIN dbo.CrmLeadDirectory d ON d.id=l.LeadId
   WHERE d.customer=0 AND (ISNULL(l.ScoreBand,'')<>d.temperature OR ISNULL(l.LeadTemperature,'')<>d.temperature);
 END;
 COMMIT;
 SELECT @created created,@existing matched,@review conflicts;
END;
GO
CREATE OR ALTER PROCEDURE dbo.CrmRecordFlow @data nvarchar(max)
AS
BEGIN
 SET XACT_ABORT ON; SET NOCOUNT ON;
 DECLARE @id bigint,@key nvarchar(400),@actor nvarchar(128),@at datetime2(3),@channel nvarchar(40),@kind nvarchar(70),
 @detail nvarchar(max),@reason nvarchar(150),@signal int,@tag nvarchar(80),@email nvarchar(320),@review bit,@optOut bit,
 @provider nvarchar(255),@campaign int,@isHelp bit,@action nvarchar(40),@revision int,@reviewId bigint,@undo bit,
 @booking nvarchar(500),@bookingStatus nvarchar(40),@appointment datetime2(3),@zone nvarchar(100),@help nvarchar(max),@skip nvarchar(250);
 SELECT @id=id,@key=eventKey,@actor=actor,@at=happened,@channel=channel,@kind=kind,@detail=detail,@reason=reason,@signal=signal,
 @tag=tag,@email=email,@review=review,@optOut=optOut,@provider=provider,@campaign=campaign,@isHelp=isHelp,@action=action,
 @revision=revision,@reviewId=reviewId,@undo=undo,@booking=booking,@bookingStatus=bookingStatus,@appointment=appointment,@zone=zone,
 @help=help,@skip=skip FROM OPENJSON(@data) WITH (id bigint,eventKey nvarchar(400),actor nvarchar(128),happened datetime2(3),
 channel nvarchar(40),kind nvarchar(70),detail nvarchar(max),reason nvarchar(150),signal int,tag nvarchar(80),email nvarchar(320),
 review bit,optOut bit,provider nvarchar(255),campaign int,isHelp bit,action nvarchar(40),revision int,reviewId bigint,undo bit,
 booking nvarchar(500),bookingStatus nvarchar(40),appointment datetime2(3),zone nvarchar(100),help nvarchar(max) AS JSON,skip nvarchar(250));
 SET @at=COALESCE(@at,SYSUTCDATETIME());
 IF @action IS NULL AND @at<(SELECT Started FROM dbo.CrmFlowStart)
 BEGIN SET @help=NULL; IF @signal IS NOT NULL OR @reason IS NOT NULL SET @review=1; END;
 BEGIN TRANSACTION;
 IF EXISTS(SELECT 1 FROM dbo.CrmFlowEvents WITH(UPDLOCK,HOLDLOCK) WHERE EventKey=@key)
 BEGIN COMMIT; SELECT 1 duplicate; RETURN; END;
 IF @reviewId IS NOT NULL
 BEGIN
  DECLARE @pending nvarchar(400),@priorLead bigint;
  SELECT @pending=EventKey,@priorLead=LeadId FROM dbo.CrmFlowEvents WITH(UPDLOCK,HOLDLOCK) WHERE EventId=@reviewId AND ReviewStatus='Pending';
  IF @pending IS NULL THROW 53401,'Review is already closed.',1;
  IF @priorLead IS NOT NULL AND @id IS NOT NULL AND @id<>@priorLead THROW 53401,'Lead mismatch.',1;
  SET @id=COALESCE(@id,@priorLead);
  IF @action<>'dismiss' AND @id IS NULL THROW 53401,'Choose a lead first.',1;
  IF @action<>'dismiss' AND NOT EXISTS(SELECT 1 FROM dbo.Leads WHERE LeadId=@id) THROW 53401,'Lead not found.',1;
  UPDATE dbo.CrmFlowEvents SET ReviewStatus=CASE WHEN @action='dismiss' THEN 'Dismissed' ELSE 'Resolved' END,LeadId=@id WHERE EventId=@reviewId;
  IF @pending LIKE 'match:%' AND @action<>'dismiss' UPDATE dbo.CrmProspectLink SET LeadId=@id WHERE ProspectId=TRY_CONVERT(bigint,SUBSTRING(@pending,7,30));
 END;
 IF @id IS NULL AND @email IS NOT NULL AND @action IS NULL
 BEGIN
  DECLARE @n int;
  SELECT @n=COUNT(*),@id=MIN(LeadId) FROM dbo.Leads WITH(UPDLOCK,HOLDLOCK) WHERE LOWER(LTRIM(RTRIM(Email)))=@email;
  IF @n=0 AND ISNULL(@review,0)=0 AND @channel='Email' AND @kind IN ('Reply','Read confirmed','Opt-out')
  BEGIN
   INSERT dbo.Leads(Name,Email,Source,Status) VALUES(LEFT(@email,255),@email,'Email','New');
   SET @id=SCOPE_IDENTITY();
  END;
  IF @n>1 SET @id=NULL;
 END;
 IF @id IS NULL AND ISNULL(@action,'')<>'dismiss' SET @review=1;
 -- Honor an unambiguous address-level opt-out even when several records share the email.
 IF @optOut=1 AND @email IS NOT NULL
 BEGIN
  UPDATE dbo.MarketingEmailPreferences WITH(UPDLOCK,HOLDLOCK)
   SET Subscribed=0,Evidence='Direct opt-out reply',UpdatedAt=SYSUTCDATETIME() WHERE Email=@email;
  IF @@ROWCOUNT=0 INSERT dbo.MarketingEmailPreferences(Email,Subscribed,Evidence) VALUES(@email,0,'Direct opt-out reply');
  UPDATE dbo.CrmHelpQueue SET State='Skipped',Reason='Recipient opted out',Updated=SYSUTCDATETIME()
   WHERE Email=@email AND State='Queued';
  UPDATE dbo.AIAcquisitionProspects SET OptedOut=1,ConsentStatus='OPTED_OUT',Status='DO_NOT_CONTACT',NextContactAt=NULL
   WHERE LOWER(LTRIM(RTRIM(Email)))=@email;
  UPDATE dbo.AIAcquisitionContactAttempts SET Status='CANCELLED',LastError='Recipient opted out',UpdatedAt=SYSUTCDATETIME()
   WHERE Channel='EMAIL' AND LOWER(LTRIM(RTRIM(ContactValue)))=@email AND Status IN ('QUEUED','RETRY') AND IsReply=0;
 END;
 DECLARE @old nvarchar(70),@new nvarchar(70),@wasCustomer bit,@converted bit=0,@status nvarchar(50),@lastEdit datetime2(3),@current int;
 IF @id IS NOT NULL
 BEGIN
  IF NOT EXISTS(SELECT 1 FROM dbo.Leads WITH(UPDLOCK,HOLDLOCK) WHERE LeadId=@id) THROW 53401,'Lead not found.',1;
  IF NOT EXISTS(SELECT 1 FROM dbo.CrmLeadState WITH(UPDLOCK,HOLDLOCK) WHERE LeadId=@id)
   INSERT dbo.CrmLeadState(LeadId,FirstSource) SELECT LeadId,Source FROM dbo.Leads WHERE LeadId=@id;
  SELECT @old=COALESCE(temperature,stage),@wasCustomer=customer,@status=originalStatus,@current=revision FROM dbo.CrmLeadDirectory WHERE id=@id;
  SELECT @lastEdit=LastEdit FROM dbo.CrmLeadState WHERE LeadId=@id;
  IF @revision IS NOT NULL AND @revision<>@current THROW 53401,'This lead changed. Refresh before editing.',1;
  IF @lastEdit>=@at AND @action IS NULL AND (@signal IS NOT NULL OR @reason IS NOT NULL) SET @review=1;
  IF @action='edit'
  BEGIN
   IF @wasCustomer=1 AND @signal IS NOT NULL THROW 53401,'Undo the conversion before updating interest.',1;
   UPDATE dbo.CrmLeadState SET
    OwnerName=COALESCE(JSON_VALUE(@data,'$.ownerName'),OwnerName), NextAction=COALESCE(JSON_VALUE(@data,'$.nextAction'),NextAction),
    DueAt=CASE WHEN JSON_VALUE(@data,'$.dueAt') IS NULL THEN DueAt ELSE TRY_CONVERT(datetime2(3),NULLIF(JSON_VALUE(@data,'$.dueAt'),'')) END,
    Notes=COALESCE(JSON_VALUE(@data,'$.notes'),Notes),
    Pinned=CASE WHEN @signal=-1 THEN NULL ELSE COALESCE(@signal,Pinned) END,LastEdit=@at,Revision=Revision+1,Changed=@at WHERE LeadId=@id;
  END;
  IF @undo=1
  BEGIN
   IF NOT EXISTS(SELECT 1 FROM dbo.CrmLeadState WHERE LeadId=@id AND Reason IS NOT NULL) THROW 53401,'No workflow conversion to undo.',1;
   UPDATE l SET ConvertedCustomer=0,Status=ISNULL(w.PriorStatus,'New'),UpdatedAt=@at FROM dbo.Leads l JOIN dbo.CrmLeadState w ON w.LeadId=l.LeadId WHERE l.LeadId=@id;
   UPDATE dbo.CrmLeadState SET Reason=NULL,ConvertedAt=NULL,Pinned=PriorPin,SignalRank=ISNULL(PriorRank,0),LastEdit=@at,Changed=@at,Revision=Revision+1 WHERE LeadId=@id;
   UPDATE p SET ConvertedLeadId=NULL,Status=CASE WHEN p.OptedOut=1 THEN 'DO_NOT_CONTACT' ELSE 'HUMAN_HANDOFF' END
    FROM dbo.AIAcquisitionProspects p JOIN dbo.CrmProspectLink x ON x.ProspectId=p.AIAcquisitionProspectId
    WHERE x.LeadId=@id AND x.SuspendedStatus IS NOT NULL AND p.ConvertedLeadId=@id;
   UPDATE dbo.CrmProspectLink SET SuspendedStatus=NULL WHERE LeadId=@id;
   UPDATE dbo.CrmFlowEvents SET Converted=0 WHERE LeadId=@id AND Converted=1;
  END;
  IF @optOut=1
  BEGIN
   UPDATE dbo.Leads SET ConsentStatus='OPTED_OUT' WHERE LeadId=@id;
   UPDATE p SET OptedOut=1,ConsentStatus='OPTED_OUT',Status='DO_NOT_CONTACT',NextContactAt=NULL FROM dbo.AIAcquisitionProspects p
    JOIN dbo.CrmProspectLink x ON x.ProspectId=p.AIAcquisitionProspectId WHERE x.LeadId=@id;
  END;
  IF (ISNULL(@review,0)=0 OR @bookingStatus='Canceled') AND ISNULL(@optOut,0)=0
  BEGIN
   IF @signal>0 AND ISNULL(@action,'')<>'edit' AND @wasCustomer=0
    UPDATE dbo.CrmLeadState SET SignalRank=@signal,Changed=SYSUTCDATETIME(),Revision=Revision+1 WHERE LeadId=@id AND SignalRank<@signal;
   IF @reason IS NOT NULL AND @wasCustomer=0
   BEGIN
    SET @converted=1;
    UPDATE dbo.CrmLeadState SET PriorStatus=@status,PriorPin=Pinned,PriorRank=SignalRank,Reason=@reason,ConvertedAt=@at,
     Changed=SYSUTCDATETIME(),SeenAt=NULL,Revision=Revision+1 WHERE LeadId=@id;
    UPDATE dbo.Leads SET Status='Customer',ConvertedCustomer=1,UpdatedAt=SYSUTCDATETIME() WHERE LeadId=@id;
    UPDATE x SET SuspendedStatus=p.Status FROM dbo.CrmProspectLink x JOIN dbo.AIAcquisitionProspects p ON x.ProspectId=p.AIAcquisitionProspectId
     WHERE x.LeadId=@id AND p.ConvertedLeadId IS NULL;
    UPDATE p SET ConvertedLeadId=@id,Status=CASE WHEN OptedOut=1 THEN 'DO_NOT_CONTACT' ELSE 'CONVERTED_TO_LEAD' END,NextContactAt=NULL
     FROM dbo.AIAcquisitionProspects p JOIN dbo.CrmProspectLink x ON x.ProspectId=p.AIAcquisitionProspectId WHERE x.LeadId=@id AND p.ConvertedLeadId IS NULL;
   END;
   IF @tag='Calendly clicked' UPDATE dbo.CrmLeadState SET BookingStatus='Booking pending' WHERE LeadId=@id AND BookingStatus IS NULL;
   IF @booking IS NOT NULL UPDATE dbo.CrmLeadState SET BookingId=@booking,BookingStatus=@bookingStatus,Appointment=COALESCE(@appointment,Appointment),
    Zone=COALESCE(@zone,Zone),BookingUpdated=@at,Changed=SYSUTCDATETIME(),SeenAt=NULL,Revision=Revision+1 WHERE LeadId=@id
    AND (BookingUpdated IS NULL OR BookingUpdated<=@at) AND (@bookingStatus<>'Canceled' OR BookingId IS NULL OR BookingId=@booking);
  END;
  IF @optOut=1 OR @converted=1 UPDATE a SET Status='CANCELLED',LastError='Closed by lead workflow',UpdatedAt=SYSUTCDATETIME()
   FROM dbo.AIAcquisitionContactAttempts a JOIN dbo.CrmProspectLink x ON x.ProspectId=a.AIAcquisitionProspectId
   WHERE x.LeadId=@id AND a.Status IN ('QUEUED','RETRY') AND a.IsReply=0;
  SELECT @new=COALESCE(temperature,stage) FROM dbo.CrmLeadDirectory WHERE id=@id;
  IF @new<>'Customer' AND (@signal IS NOT NULL OR @undo=1)
   UPDATE dbo.Leads SET LeadTemperature=@new,ScoreBand=@new,UpdatedAt=SYSUTCDATETIME() WHERE LeadId=@id;
 END;
 IF @help IS NOT NULL AND @id IS NOT NULL AND ISNULL(@isHelp,0)=0 AND @provider IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM dbo.CrmHelpQueue WITH(UPDLOCK,HOLDLOCK) WHERE OriginalId=@provider)
  AND (@skip IS NOT NULL OR ISNULL(@review,0)=0)
  INSERT dbo.CrmHelpQueue(OriginalId,LeadId,CampaignId,Email,FirstName,ContentJson,State,Reason)
   VALUES(@provider,@id,@campaign,@email,JSON_VALUE(@data,'$.firstName'),@help,CASE WHEN @skip IS NULL THEN 'Queued' ELSE 'Skipped' END,@skip);
 INSERT dbo.CrmFlowEvents(EventKey,LeadId,Channel,Kind,Detail,Evidence,Actor,Tag,BeforeState,AfterState,Converted,ReviewStatus,ProviderId,CampaignId,Email,IsHelp,Happened)
 VALUES(@key,@id,@channel,@kind,@detail,JSON_QUERY(@data,'$.evidence'),@actor,CASE WHEN ISNULL(@review,0)=0 THEN @tag END,@old,@new,@converted,
 CASE WHEN @review=1 THEN 'Pending' END,@provider,@campaign,@email,ISNULL(@isHelp,0),@at);
 COMMIT;
 SELECT @id id,@converted converted,@review review;
END;
GO
