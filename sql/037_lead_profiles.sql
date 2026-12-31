-- Store secondary people outside the lead and all marketing identity views.
SET XACT_ABORT ON;
GO
IF OBJECT_ID(N'dbo.CrmLeadContacts','U') IS NULL
BEGIN
 CREATE TABLE dbo.CrmLeadContacts(
   ContactId bigint IDENTITY PRIMARY KEY,
   LeadId bigint NOT NULL REFERENCES dbo.Leads(LeadId) ON DELETE CASCADE,
   Name nvarchar(255) NOT NULL, Position nvarchar(160) NOT NULL DEFAULT '',
   Phone nvarchar(80) NOT NULL DEFAULT '', Mobile nvarchar(80) NOT NULL DEFAULT '',
   Email nvarchar(254) NOT NULL DEFAULT '', Address nvarchar(600) NOT NULL DEFAULT '',
   Revision int NOT NULL DEFAULT 0, Archived bit NOT NULL DEFAULT 0,
   CreatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(), UpdatedAt datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME());
 CREATE INDEX IX_CrmLeadContacts_Lead ON dbo.CrmLeadContacts(LeadId,Archived);
END;
IF COL_LENGTH('dbo.MarketingEmailRecipients','LeadId') IS NULL
 ALTER TABLE dbo.MarketingEmailRecipients ADD LeadId bigint NULL;
GO
CREATE OR ALTER PROCEDURE dbo.CrmSaveLeadProfile
 @LeadId bigint=NULL, @Name nvarchar(255), @Email nvarchar(320)=NULL, @Phone nvarchar(80)=NULL,
 @Facebook nvarchar(500)=NULL, @Instagram nvarchar(500)=NULL, @X nvarchar(500)=NULL,
 @Source nvarchar(100)=N'Manual', @EstimatedValue decimal(19,4)=0, @LastIntent nvarchar(64)=NULL,
 @CrmNotes nvarchar(max)=NULL, @LastIntentProvided bit=0, @CrmNotesProvided bit=0,
 @FirstName nvarchar(120)=NULL, @LastName nvarchar(120)=NULL, @Company nvarchar(255)=NULL, @Provided nvarchar(max)=NULL
AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 BEGIN TRANSACTION;
 DECLARE @create bit=CASE WHEN @LeadId IS NULL THEN 1 ELSE 0 END, @matches int;
 DECLARE @fields TABLE(k nvarchar(100));
 INSERT @fields SELECT value FROM OPENJSON(@Provided);
 IF @create=1
 BEGIN
   SELECT @LeadId=MIN(LeadId),@matches=COUNT(*) FROM dbo.Leads WITH(UPDLOCK,HOLDLOCK)
   WHERE (NULLIF(@Email,'') IS NOT NULL AND Email=@Email)
      OR (dbo.CrmPhone(@Phone) IS NOT NULL AND dbo.CrmPhone(Phone)=dbo.CrmPhone(@Phone))
      OR (NULLIF(@Instagram,'') IS NOT NULL AND REPLACE(Instagram,'@','')=REPLACE(@Instagram,'@',''))
      OR (NULLIF(@Facebook,'') IS NOT NULL AND REPLACE(Facebook,'@','')=REPLACE(@Facebook,'@',''))
      OR (NULLIF(@X,'') IS NOT NULL AND REPLACE([X],'@','')=REPLACE(@X,'@',''));
   IF @matches>1 OR EXISTS(SELECT 1 FROM dbo.Leads WHERE LeadId=@LeadId AND NULLIF(@Email,'') IS NOT NULL AND NULLIF(Email,'') IS NOT NULL AND Email<>@Email)
     THROW 53703,'Contact details match more than one identity. Check existing leads before saving.',1;
 END;
 IF @LeadId IS NULL
 BEGIN
   INSERT dbo.Leads(Name,FirstName,LastName,DisplayName,Company,Email,Phone,SocialUsername,Facebook,Instagram,[X],Source,
     EstimatedValue,Status,LastIntent,CrmNotes)
   VALUES(@Name,@FirstName,@LastName,@Name,@Company,@Email,@Phone,LEFT(COALESCE(@Instagram,@Facebook,@X),255),@Facebook,@Instagram,@X,@Source,
     @EstimatedValue,'New',CASE WHEN @LastIntentProvided=1 THEN @LastIntent END,CASE WHEN @CrmNotesProvided=1 THEN @CrmNotes END);
   SET @LeadId=SCOPE_IDENTITY();
   INSERT dbo.CrmLeadState(LeadId,FirstSource) VALUES(@LeadId,@Source);
 END
 ELSE
 BEGIN
   DECLARE @oldEmail nvarchar(320),@oldName nvarchar(255),@oldIg nvarchar(500),@oldFb nvarchar(500),@oldX nvarchar(500);
   SELECT @oldEmail=Email,@oldName=Name,@oldIg=Instagram,@oldFb=Facebook,@oldX=[X],
    @FirstName=CASE WHEN @create=1 THEN COALESCE(NULLIF(FirstName,''),@FirstName)
      WHEN NOT EXISTS(SELECT 1 FROM @fields WHERE k='firstName') AND @Provided IS NOT NULL THEN FirstName ELSE @FirstName END,
    @LastName=CASE WHEN @create=1 THEN COALESCE(NULLIF(LastName,''),@LastName)
      WHEN NOT EXISTS(SELECT 1 FROM @fields WHERE k='lastName') AND @Provided IS NOT NULL THEN LastName ELSE @LastName END,
    @Company=CASE WHEN @create=1 THEN COALESCE(NULLIF(Company,''),@Company)
      WHEN NOT EXISTS(SELECT 1 FROM @fields WHERE k='company') THEN Company ELSE @Company END,
    @Email=CASE WHEN @create=1 THEN COALESCE(NULLIF(Email,''),@Email)
      WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='email') THEN Email ELSE @Email END,
    @Phone=CASE WHEN @create=1 THEN COALESCE(NULLIF(Phone,''),@Phone)
      WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='phone') THEN Phone ELSE @Phone END,
    @Instagram=CASE WHEN @create=1 THEN COALESCE(NULLIF(Instagram,''),@Instagram)
      WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='instagram') THEN Instagram ELSE @Instagram END,
    @Facebook=CASE WHEN @create=1 THEN COALESCE(NULLIF(Facebook,''),@Facebook)
      WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='facebook') THEN Facebook ELSE @Facebook END,
    @X=CASE WHEN @create=1 THEN COALESCE(NULLIF([X],''),@X)
      WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='x') THEN [X] ELSE @X END,
    @Source=CASE WHEN @create=1 OR (@Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='source')) THEN Source ELSE @Source END,
    @EstimatedValue=CASE WHEN @create=1 OR (@Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='value')) THEN EstimatedValue ELSE @EstimatedValue END
   FROM dbo.Leads WITH(UPDLOCK,HOLDLOCK) WHERE LeadId=@LeadId;
   IF @@ROWCOUNT=0 BEGIN COMMIT; RETURN; END;
   IF EXISTS(SELECT 1 FROM dbo.Leads WITH(UPDLOCK,HOLDLOCK) WHERE LeadId<>@LeadId AND
      ((@Email IS NOT NULL AND @Email<>ISNULL(@oldEmail,'') AND Email=@Email) OR
       (@Instagram IS NOT NULL AND @Instagram<>ISNULL(@oldIg,'') AND REPLACE(Instagram,'@','')=REPLACE(@Instagram,'@','')) OR
       (@Facebook IS NOT NULL AND @Facebook<>ISNULL(@oldFb,'') AND REPLACE(Facebook,'@','')=REPLACE(@Facebook,'@','')) OR
       (@X IS NOT NULL AND @X<>ISNULL(@oldX,'') AND REPLACE([X],'@','')=REPLACE(@X,'@',''))))
     THROW 53703,'That email or social profile is already linked to another lead.',1;
   IF @Provided IS NOT NULL
    SET @Name=COALESCE(NULLIF(LTRIM(RTRIM(CONCAT(@FirstName,N' ',@LastName))),''),
     CASE WHEN NOT EXISTS(SELECT 1 FROM @fields WHERE k IN ('name','firstName','lastName')) THEN @oldName END,
     @Company,@Instagram,@Facebook,@X,@Email,@Phone,@oldName);
   UPDATE dbo.Leads SET Name=@Name,DisplayName=@Name,FirstName=@FirstName,LastName=@LastName,Company=@Company,
     Email=@Email,Phone=@Phone,SocialUsername=LEFT(COALESCE(@Instagram,@Facebook,@X),255),
     Facebook=@Facebook,Instagram=@Instagram,[X]=@X,Source=@Source,EstimatedValue=@EstimatedValue,
     ConsentStatus=CASE WHEN ISNULL(@oldEmail,'')<>ISNULL(@Email,'') AND ConsentStatus IN ('GRANTED','OPT_IN') THEN NULL ELSE ConsentStatus END,
     LastIntent=CASE WHEN @LastIntentProvided=1 THEN @LastIntent ELSE LastIntent END,
     CrmNotes=CASE WHEN @CrmNotesProvided=1 THEN @CrmNotes ELSE CrmNotes END,
     UpdatedAt=SYSUTCDATETIME() WHERE LeadId=@LeadId;
 END;
 COMMIT;
 SELECT l.LeadId,l.Name,l.FirstName,l.LastName,l.Company,l.DisplayName,l.Email,l.Phone,l.SocialUsername,l.Facebook,l.Instagram,l.[X],
  l.Source SourceChannel,l.Status,l.EstimatedValue Value,d.score LeadScore,d.temperature LeadTemperature,l.LastIntent,l.CrmNotes,l.CreatedAt,l.UpdatedAt
 FROM dbo.Leads l JOIN dbo.CrmLeadDirectory d ON d.id=l.LeadId WHERE l.LeadId=@LeadId;
END;
GO
CREATE OR ALTER PROCEDURE dbo.SocialLead_Create
 @Name nvarchar(255), @Email nvarchar(320)=NULL, @Phone nvarchar(80)=NULL,
 @Facebook nvarchar(500)=NULL, @Instagram nvarchar(500)=NULL, @X nvarchar(500)=NULL,
 @Source nvarchar(100)=N'Manual', @EstimatedValue decimal(19,4)=0, @LastIntent nvarchar(64)=NULL,
 @CrmNotes nvarchar(max)=NULL, @LastIntentProvided bit=0, @CrmNotesProvided bit=0,
 @FirstName nvarchar(120)=NULL, @LastName nvarchar(120)=NULL, @Company nvarchar(255)=NULL, @Provided nvarchar(max)=NULL
AS
BEGIN
 SET NOCOUNT ON;
 EXEC dbo.CrmSaveLeadProfile NULL,@Name,@Email,@Phone,@Facebook,@Instagram,@X,@Source,@EstimatedValue,
  @LastIntent,@CrmNotes,@LastIntentProvided,@CrmNotesProvided,@FirstName,@LastName,@Company,@Provided;
END;
GO
CREATE OR ALTER PROCEDURE dbo.SocialLead_Update
 @LeadId bigint, @Name nvarchar(255), @Email nvarchar(320)=NULL, @Phone nvarchar(80)=NULL,
 @Facebook nvarchar(500)=NULL, @Instagram nvarchar(500)=NULL, @X nvarchar(500)=NULL,
 @Source nvarchar(100)=N'Manual', @EstimatedValue decimal(19,4)=0, @LastIntent nvarchar(64)=NULL,
 @CrmNotes nvarchar(max)=NULL, @LastIntentProvided bit=0, @CrmNotesProvided bit=0,
 @FirstName nvarchar(120)=NULL, @LastName nvarchar(120)=NULL, @Company nvarchar(255)=NULL, @Provided nvarchar(max)=NULL
AS
BEGIN
 SET NOCOUNT ON;
 EXEC dbo.CrmSaveLeadProfile @LeadId,@Name,@Email,@Phone,@Facebook,@Instagram,@X,@Source,@EstimatedValue,
  @LastIntent,@CrmNotes,@LastIntentProvided,@CrmNotesProvided,@FirstName,@LastName,@Company,@Provided;
END;
GO
CREATE OR ALTER PROCEDURE dbo.CrmImportLeads @data nvarchar(max),@apply bit AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 DECLARE @plan TABLE(line int, outcome nvarchar(60),id bigint,labels nvarchar(max));
 DECLARE @line int,@name nvarchar(255),@given nvarchar(120),@family nvarchar(120),@company nvarchar(255),@mail nvarchar(320),@phone nvarchar(80),@ig nvarchar(500),
  @facebook nvarchar(500), @x nvarchar(500), @tags nvarchar(max), @deny bit, @id bigint,@n int,@action nvarchar(60),@lock int;
 BEGIN TRANSACTION;
 EXEC @lock=sys.sp_getapplock @Resource='CRM intake',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
 IF @lock<0 THROW 53401,'Lead import is busy. Try again.',1;
 DECLARE newRows CURSOR LOCAL FAST_FORWARD FOR
 SELECT line,LEFT(COALESCE(NULLIF(contactName,''),NULLIF(companyName,''),NULLIF(instagram,''),NULLIF(email,''),phone),255),
  NULLIF(companyName,''),NULLIF(firstName,''),NULLIF(lastName,''),NULLIF(email,''),NULLIF(phone,''),
 NULLIF(REPLACE(instagram,'@',''),''),facebook,x,tags,optedOut
 FROM OPENJSON(@data) WITH(line int,contactName nvarchar(255),companyName nvarchar(255),firstName nvarchar(120),lastName nvarchar(120),email nvarchar(320),
  phone nvarchar(80),instagram nvarchar(500),facebook nvarchar(500),x nvarchar(500),tags nvarchar(max) AS JSON,optedOut bit)
 ORDER BY line;
 OPEN newRows;
 FETCH NEXT FROM newRows INTO @line,@name,@company,@given,@family,@mail,@phone,@ig,@facebook,@x,@tags,@deny;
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
   INSERT dbo.Leads(Name,Company,FirstName,LastName,Email,Phone,Instagram,Facebook,[X],Source,Status,LeadScore,ScoreBand,LeadTemperature,ConsentStatus)
   VALUES(@name,@company,@given,@family,@mail,@phone,@ig,@facebook,@x,N'Excel / CSV','New',0,'COLD','COLD',CASE WHEN @deny=1 THEN 'OPTED_OUT' END);
   SET @id=SCOPE_IDENTITY();
   INSERT dbo.CrmLeadState(LeadId,FirstSource) VALUES(@id,N'Excel / CSV');
  END;
  IF @action='Existing' AND @apply=1
  BEGIN
   UPDATE dbo.Leads SET Email=COALESCE(NULLIF(Email,''),@mail),Phone=COALESCE(NULLIF(Phone,''),@phone),
    Company=COALESCE(NULLIF(Company,''),@company),FirstName=COALESCE(NULLIF(FirstName,''),@given),
    LastName=COALESCE(NULLIF(LastName,''),@family),Instagram=COALESCE(NULLIF(Instagram,''),@ig),
    Facebook=COALESCE(NULLIF(Facebook,''),@facebook),[X]=COALESCE(NULLIF([X],''),@x),
    ConsentStatus=CASE WHEN @deny=1 THEN 'OPTED_OUT' ELSE ConsentStatus END WHERE LeadId=@id;
   IF @deny=1 UPDATE p SET OptedOut=1,Status='DO_NOT_CONTACT',ConsentStatus='OPTED_OUT',NextContactAt=NULL
     FROM dbo.AIAcquisitionProspects p JOIN dbo.CrmProspectLink x ON x.ProspectId=p.AIAcquisitionProspectId WHERE x.LeadId=@id;
  END;
  INSERT @plan VALUES(@line,@action,@id,@tags);
  FETCH NEXT FROM newRows INTO @line,@name,@company,@given,@family,@mail,@phone,@ig,@facebook,@x,@tags,@deny;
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
    Instagram=COALESCE(NULLIF(l.Instagram,''),p.Instagram),Facebook=COALESCE(NULLIF(l.Facebook,''),p.Facebook),
    [X]=COALESCE(NULLIF(l.[X],''),p.[X]),Company=COALESCE(NULLIF(l.Company,''),LEFT(p.CompanyName,255)),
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
CREATE OR ALTER VIEW dbo.CrmLeadSocialProfiles AS
 SELECT l.LeadId,COALESCE(NULLIF(l.Instagram,''),a.ig) Instagram,
   COALESCE(NULLIF(l.Facebook,''),a.fb) Facebook,COALESCE(NULLIF(l.[X],''),a.tw) [X]
 FROM dbo.Leads l OUTER APPLY (
  SELECT MAX(CASE WHEN p.Code='instagram' THEN NULLIF(s.Username,'') END) ig,
    MAX(CASE WHEN p.Code='facebook' THEN NULLIF(s.Username,'') END) fb,
    MAX(CASE WHEN p.Code IN ('x','twitter') THEN NULLIF(s.Username,'') END) tw
  FROM dbo.SocialAccounts s JOIN dbo.SocialPlatforms p ON p.SocialPlatformId=s.SocialPlatformId
  WHERE s.LeadId=l.LeadId) a;
GO
CREATE OR ALTER PROCEDURE dbo.SocialLead_GetUnified @LeadId BIGINT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT LeadId, Name, FirstName, LastName, DisplayName, Company, Email, Phone, SocialUsername, profiles.Facebook, profiles.Instagram, profiles.[X], Country, StateRegion, City,
        flowChannel SourceChannel, Status, EstimatedValue Value, flowScore LeadScore, flowBand LeadTemperature, flowBand ScoreBand,
        IntentScore, EngagementScore, FitScore, RecencyScore, SourceScore, ScoreReason, LastScoredAt,
        LastIntent, ProductServiceInterest, QualificationJson, Budget, PurchaseTimeline, PreferredContactMethod,
        AssignedSalesperson, ConsentStatus, CrmNotes, ConvertedCustomer, LostReason, FirstContactAt, LastContactAt,
        LastInteractionAt, LastInteractionType, LastInteractionText, LastResponseAt, LastResponseType,
        LastResponseText, CreatedAt, UpdatedAt
    FROM dbo.Leads OUTER APPLY (SELECT sp.Facebook,sp.Instagram,sp.[X] FROM dbo.CrmLeadSocialProfiles sp WHERE sp.LeadId=dbo.Leads.LeadId) profiles
    CROSS JOIN (SELECT score flowScore,COALESCE(temperature,'CUSTOMER') flowBand,source flowChannel FROM dbo.CrmLeadDirectory WHERE id=@LeadId) flow WHERE LeadId = @LeadId;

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
CREATE OR ALTER PROCEDURE dbo.SocialLead_GetRecent
    @Limit INT = 500
AS
BEGIN
    SET NOCOUNT ON;
    SET @Limit = CASE WHEN @Limit < 1 THEN 1 WHEN @Limit > 500 THEN 500 ELSE @Limit END;

    SELECT TOP (@Limit)
        l.LeadId, l.Name, l.FirstName, l.LastName, l.DisplayName, l.Company,
        l.Email, l.Phone, l.Country, l.StateRegion, l.City,
        l.SocialUsername, sp.Facebook, sp.Instagram, sp.[X],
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
    FROM dbo.Leads l JOIN dbo.CrmLeadSocialProfiles sp ON sp.LeadId=l.LeadId JOIN dbo.CrmLeadDirectory d ON d.id=l.LeadId
    ORDER BY l.CreatedAt DESC, l.LeadId DESC;
END;
GO
