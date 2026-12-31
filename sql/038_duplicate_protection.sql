-- Existing duplicates remain available for correction. Block new conflicts for every writer.
SET XACT_ABORT ON;
GO
CREATE OR ALTER FUNCTION dbo.CrmIdentityKey(@channel varchar(12),@raw nvarchar(500))
RETURNS nvarchar(500) AS
BEGIN
 DECLARE @v nvarchar(500)=LOWER(LTRIM(RTRIM(REPLACE(REPLACE(REPLACE(REPLACE(@raw,CHAR(9),' '),CHAR(10),' '),CHAR(13),' '),NCHAR(160),' '))));
 IF @v IS NULL OR @v='' RETURN NULL;
 IF @channel='email' RETURN NULLIF(CASE WHEN LEFT(@v,7)='mailto:' THEN SUBSTRING(@v,8,500) ELSE @v END,'');
 IF @channel NOT IN ('instagram','facebook','x') RETURN NULL;
 IF LEFT(@v,8)='https://' SET @v=SUBSTRING(@v,9,500);
 IF LEFT(@v,7)='http://' SET @v=SUBSTRING(@v,8,500);
 IF LEFT(@v,2)='//' SET @v=SUBSTRING(@v,3,500);
 DECLARE @host nvarchar(500)=LEFT(@v,CHARINDEX('/',@v+'/')-1);
 IF LEFT(@host,4)='www.' SET @host=SUBSTRING(@host,5,500);
 IF LEFT(@host,2)='m.' SET @host=SUBSTRING(@host,3,500);
 IF LEFT(@host,7)='mobile.' SET @host=SUBSTRING(@host,8,500);
 IF CHARINDEX('/',@v)>0 AND ((@channel='instagram' AND @host IN ('instagram.com','instagr.am'))
   OR (@channel='facebook' AND @host IN ('facebook.com','fb.com','fb.me'))
   OR (@channel='x' AND @host IN ('x.com','twitter.com')))
  SET @v=SUBSTRING(@v,CHARINDEX('/',@v)+1,500);
 IF @channel='facebook' AND LEFT(@v,15)='profile.php?id=' SET @v=SUBSTRING(@v,16,500);
 IF @channel='instagram' AND LEFT(@v,3)='_u/' SET @v=SUBSTRING(@v,4,500);
 WHILE LEFT(@v,1) IN ('@','/') SET @v=SUBSTRING(@v,2,500);
 SET @v=LEFT(@v,PATINDEX('%[/?#&]%',@v+'/')-1);
 RETURN NULLIF(LTRIM(RTRIM(@v)),'');
END;
GO
CREATE OR ALTER FUNCTION dbo.CrmIdentityKeys(@email nvarchar(320),@instagram nvarchar(500),@facebook nvarchar(500),@x nvarchar(500))
RETURNS TABLE AS RETURN
 SELECT channel,dbo.CrmIdentityKey(channel,rawValue) normalized
 FROM (VALUES ('email',@email),('instagram',@instagram),('facebook',@facebook),('x',@x)) v(channel,rawValue)
 WHERE NULLIF(rawValue,'') IS NOT NULL;
GO
-- L = primary lead, S = linked social account, C = active secondary contact.
-- Linked accounts can mirror the same lead's handle. Contacts own their own addresses.
CREATE OR ALTER VIEW dbo.CrmIdentitySources AS
 SELECT 'L' origin,l.LeadId recordId,l.LeadId leadId,k.channel,k.normalized
 FROM dbo.Leads l
 CROSS APPLY (SELECT CASE WHEN NULLIF(l.SocialUsername,'') IS NOT NULL THEN l.SocialUsername
   WHEN LEFT(l.Name,1)='@' THEN l.Name END username) g
 CROSS APPLY (SELECT CASE WHEN NULLIF(l.Instagram,'') IS NULL AND NULLIF(l.Facebook,'') IS NULL AND NULLIF(l.[X],'') IS NULL THEN g.username END handle) s
 CROSS APPLY dbo.CrmIdentityKeys(l.Email,
  COALESCE(NULLIF(l.Instagram,''),CASE WHEN l.Source LIKE '%instagram%' THEN s.handle END),
  COALESCE(NULLIF(l.Facebook,''),CASE WHEN l.Source LIKE '%facebook%' THEN s.handle END),
  COALESCE(NULLIF(l.[X],''),CASE WHEN l.Source IN ('x','twitter','x / twitter') OR l.Source LIKE 'x %' THEN s.handle END)) k
 UNION ALL
 SELECT 'S',a.SocialAccountId,a.LeadId,p.channel,dbo.CrmIdentityKey(p.channel,a.Username)
 FROM dbo.SocialAccounts a JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId=a.SocialPlatformId
 CROSS APPLY (SELECT CASE WHEN sp.Code='twitter' THEN 'x' ELSE LOWER(sp.Code) END channel) p
 WHERE a.LeadId IS NOT NULL AND p.channel IN ('instagram','facebook','x') AND NULLIF(a.Username,'') IS NOT NULL
 UNION ALL
 SELECT 'C',c.ContactId,c.LeadId,'email',dbo.CrmIdentityKey('email',c.Email) FROM dbo.CrmLeadContacts c
 WHERE c.Archived=0 AND NULLIF(c.Email,'') IS NOT NULL;
GO
IF OBJECT_ID('dbo.CrmIdentityIndex','U') IS NULL
BEGIN
 CREATE TABLE dbo.CrmIdentityIndex (
  origin char(1) NOT NULL,recordId bigint NOT NULL,leadId bigint NOT NULL,channel varchar(12) NOT NULL,
  normalized nvarchar(500) NOT NULL, PRIMARY KEY(origin,recordId,channel));
 CREATE INDEX IX_CrmIdentityLookup ON dbo.CrmIdentityIndex(channel,normalized) INCLUDE(leadId);
 INSERT dbo.CrmIdentityIndex(origin,recordId,leadId,channel,normalized)
 SELECT origin,recordId,leadId,channel,normalized FROM dbo.CrmIdentitySources WHERE normalized IS NOT NULL;
END;
GO
CREATE OR ALTER FUNCTION dbo.CrmIdentityMatches(
 @email nvarchar(320),@instagram nvarchar(500),@facebook nvarchar(500),@x nvarchar(500),@leadId bigint,@contactId bigint)
RETURNS TABLE AS RETURN
 SELECT DISTINCT k.channel,i.leadId,i.origin
 FROM dbo.CrmIdentityKeys(@email,@instagram,@facebook,@x) k
 JOIN dbo.CrmIdentityIndex i ON i.channel=k.channel AND i.normalized=k.normalized
 WHERE (i.origin='C' AND (@contactId IS NULL OR i.recordId<>@contactId))
  OR (i.origin<>'C' AND (@leadId IS NULL OR i.leadId<>@leadId));
GO
CREATE OR ALTER PROCEDURE dbo.CrmSyncIdentities @origin char(1),@ids nvarchar(max)
AS
BEGIN
 SET NOCOUNT ON;
 DECLARE @lock int;
 EXEC @lock=sys.sp_getapplock @Resource='CRM identity writes',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=12000;
 IF @lock<0 THROW 53801,'Identity check is busy. Please retry.',1;
 DECLARE @changed TABLE(id bigint PRIMARY KEY);
 INSERT @changed SELECT id FROM OPENJSON(@ids) WITH(id bigint);
 DECLARE @fresh TABLE(recordId bigint,leadId bigint,channel varchar(12),normalized nvarchar(500),PRIMARY KEY(recordId,channel));
 INSERT @fresh SELECT s.recordId,s.leadId,s.channel,s.normalized
 FROM @changed d JOIN dbo.CrmIdentitySources s ON s.recordId=d.id
 WHERE s.origin=@origin AND s.normalized IS NOT NULL OPTION(RECOMPILE);
 -- Keep unchanged entries so edits to unrelated fields do not reintroduce legacy conflicts.
 DELETE i FROM dbo.CrmIdentityIndex i JOIN @changed d ON i.recordId=d.id
 WHERE i.origin=@origin AND NOT EXISTS (SELECT 1 FROM @fresh f WHERE f.recordId=i.recordId AND f.leadId=i.leadId
   AND f.channel=i.channel AND f.normalized=i.normalized);
 DELETE f FROM @fresh f JOIN dbo.CrmIdentityIndex i ON i.origin=@origin AND i.recordId=f.recordId AND i.channel=f.channel;
 INSERT dbo.CrmIdentityIndex(origin,recordId,leadId,channel,normalized) SELECT @origin,recordId,leadId,channel,normalized FROM @fresh;
 DECLARE @field varchar(12);
 SELECT TOP(1) @field=f.channel FROM @fresh f JOIN dbo.CrmIdentityIndex i WITH(UPDLOCK,HOLDLOCK)
 ON f.channel=i.channel AND f.normalized=i.normalized
 WHERE (i.origin<>@origin OR i.recordId<>f.recordId) AND (i.origin='C' OR @origin='C' OR i.leadId<>f.leadId)
 ORDER BY f.channel;
 IF @field IS NOT NULL
 BEGIN
  DECLARE @message nvarchar(250)=CONCAT('Duplicate ',CASE @field WHEN 'email' THEN 'email address' WHEN 'facebook' THEN 'Facebook handle'
   WHEN 'instagram' THEN 'Instagram handle' ELSE 'X handle' END,'. This value already belongs to another record.');
  THROW 53801,@message,1;
 END;
END;
GO
CREATE OR ALTER TRIGGER dbo.CrmIdentity_Leads ON dbo.Leads
AFTER INSERT,UPDATE,DELETE AS
BEGIN
 SET NOCOUNT ON;
 IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
 IF EXISTS(SELECT 1 FROM inserted) AND NOT (UPDATE([Email]) OR UPDATE([Instagram]) OR UPDATE([Facebook]) OR UPDATE([X]) OR UPDATE([SocialUsername]) OR UPDATE([Source]) OR UPDATE([Name])) RETURN;
 DECLARE @ids nvarchar(max)=(SELECT id FROM (SELECT LeadId id FROM inserted UNION SELECT LeadId FROM deleted) d FOR JSON PATH);
 EXEC dbo.CrmSyncIdentities 'L',@ids;
END;
GO
CREATE OR ALTER TRIGGER dbo.CrmIdentity_SocialAccounts ON dbo.SocialAccounts
AFTER INSERT,UPDATE,DELETE AS
BEGIN
 SET NOCOUNT ON;
 IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
 IF EXISTS(SELECT 1 FROM inserted) AND NOT (UPDATE([LeadId]) OR UPDATE([SocialPlatformId]) OR UPDATE([Username])) RETURN;
 DECLARE @ids nvarchar(max)=(SELECT id FROM (SELECT SocialAccountId id FROM inserted UNION SELECT SocialAccountId FROM deleted) d FOR JSON PATH);
 EXEC dbo.CrmSyncIdentities 'S',@ids;
END;
GO
CREATE OR ALTER TRIGGER dbo.CrmIdentity_CrmLeadContacts ON dbo.CrmLeadContacts
AFTER INSERT,UPDATE,DELETE AS
BEGIN
 SET NOCOUNT ON;
 IF NOT EXISTS(SELECT 1 FROM inserted) AND NOT EXISTS(SELECT 1 FROM deleted) RETURN;
 IF EXISTS(SELECT 1 FROM inserted) AND NOT (UPDATE([Email]) OR UPDATE([Archived]) OR UPDATE([LeadId])) RETURN;
 DECLARE @ids nvarchar(max)=(SELECT id FROM (SELECT ContactId id FROM inserted UNION SELECT ContactId FROM deleted) d FOR JSON PATH);
 EXEC dbo.CrmSyncIdentities 'C',@ids;
END;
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
 DECLARE @fields TABLE(k nvarchar(100));
 INSERT @fields SELECT value FROM OPENJSON(@Provided);
 -- An explicit Add must never become an update to a different person.
 DECLARE @duplicate varchar(12);
 SELECT TOP(1) @duplicate=channel FROM dbo.CrmIdentityMatches(@Email,@Instagram,@Facebook,@X,@LeadId,NULL)
 ORDER BY CASE WHEN channel='email' THEN 0 ELSE 1 END,channel;
 IF @duplicate IS NOT NULL
 BEGIN
  DECLARE @message nvarchar(250)=CONCAT('Duplicate ',CASE @duplicate WHEN 'email' THEN 'email address'
   WHEN 'instagram' THEN 'Instagram handle' WHEN 'facebook' THEN 'Facebook handle' ELSE 'X handle' END,
   '. This value already belongs to another record.');
  THROW 53801,@message,1;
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
   DECLARE @oldEmail nvarchar(320),@oldName nvarchar(255);
   SELECT @oldEmail=Email,@oldName=Name,
    @FirstName=CASE WHEN NOT EXISTS(SELECT 1 FROM @fields WHERE k='firstName') AND @Provided IS NOT NULL THEN FirstName ELSE @FirstName END,
    @LastName=CASE WHEN NOT EXISTS(SELECT 1 FROM @fields WHERE k='lastName') AND @Provided IS NOT NULL THEN LastName ELSE @LastName END,
    @Company=CASE WHEN NOT EXISTS(SELECT 1 FROM @fields WHERE k='company') THEN Company ELSE @Company END,
    @Email=CASE WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='email') THEN Email ELSE @Email END,
    @Phone=CASE WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='phone') THEN Phone ELSE @Phone END,
    @Instagram=CASE WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='instagram') THEN Instagram ELSE @Instagram END,
    @Facebook=CASE WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='facebook') THEN Facebook ELSE @Facebook END,
    @X=CASE WHEN @Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='x') THEN [X] ELSE @X END,
    @Source=CASE WHEN (@Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='source')) THEN Source ELSE @Source END,
    @EstimatedValue=CASE WHEN (@Provided IS NOT NULL AND NOT EXISTS(SELECT 1 FROM @fields WHERE k='value')) THEN EstimatedValue ELSE @EstimatedValue END
   FROM dbo.Leads WITH(UPDLOCK,HOLDLOCK) WHERE LeadId=@LeadId;
   IF @@ROWCOUNT=0 BEGIN COMMIT; RETURN; END;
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
CREATE OR ALTER PROCEDURE dbo.CrmImportLeads @data nvarchar(max),@apply bit AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT ON;
 DECLARE @plan TABLE(line int, outcome nvarchar(60),id bigint,labels nvarchar(max));
 DECLARE @line int,@name nvarchar(255),@given nvarchar(120),@family nvarchar(120),@company nvarchar(255),@mail nvarchar(320),@phone nvarchar(80),@ig nvarchar(500),
  @facebook nvarchar(500), @x nvarchar(500), @tags nvarchar(max), @deny bit, @id bigint,@n int,@action nvarchar(60),@lock int;
 BEGIN TRANSACTION;
 EXEC @lock=sys.sp_getapplock @Resource='CRM intake',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
 IF @lock<0 THROW 53401,'Lead import is busy. Try again.',1;
 DECLARE @field varchar(12);
 DECLARE @accepted TABLE (channel varchar(12),normalized nvarchar(500));
 DECLARE newRows CURSOR LOCAL FAST_FORWARD FOR
 SELECT line,LEFT(COALESCE(NULLIF(contactName,''),NULLIF(companyName,''),NULLIF(instagram,''),NULLIF(email,''),phone),255),
  NULLIF(companyName,''),NULLIF(firstName,''),NULLIF(lastName,''),NULLIF(email,''),NULLIF(phone,''),
 NULLIF(instagram,''),NULLIF(facebook,''),NULLIF(x,''),tags,optedOut
 FROM OPENJSON(@data) WITH(line int,contactName nvarchar(255),companyName nvarchar(255),firstName nvarchar(120),lastName nvarchar(120),email nvarchar(320),
  phone nvarchar(80),instagram nvarchar(500),facebook nvarchar(500),x nvarchar(500),tags nvarchar(max) AS JSON,optedOut bit)
 ORDER BY line;
 OPEN newRows;
 FETCH NEXT FROM newRows INTO @line,@name,@company,@given,@family,@mail,@phone,@ig,@facebook,@x,@tags,@deny;
 WHILE @@FETCH_STATUS=0
 BEGIN
  SELECT @field=NULL,@id=NULL,@action=NULL;
  SELECT TOP(1) @field=channel FROM (
   SELECT channel FROM dbo.CrmIdentityMatches(@mail,@ig,@facebook,@x,NULL,NULL)
   UNION ALL SELECT k.channel FROM dbo.CrmIdentityKeys(@mail,@ig,@facebook,@x) k
    JOIN @accepted b ON b.channel=k.channel AND b.normalized=k.normalized
  ) conflicts ORDER BY CASE WHEN channel='email' THEN 0 ELSE 1 END,channel;
  IF @field IS NOT NULL
   SET @action=CONCAT('Duplicate ',CASE @field WHEN 'email' THEN 'email address' WHEN 'instagram' THEN 'Instagram handle'
     WHEN 'facebook' THEN 'Facebook handle' ELSE 'X handle' END,' - rejected');
  ELSE BEGIN
   SELECT @id=MIN(l.LeadId),@n=COUNT(*) FROM dbo.Leads l WITH(UPDLOCK,HOLDLOCK)
    WHERE dbo.CrmPhone(@phone) IS NOT NULL AND dbo.CrmPhone(l.Phone)=dbo.CrmPhone(@phone);
   SET @action=CASE WHEN @n>1 OR EXISTS(SELECT 1 FROM dbo.Leads WHERE LeadId=@id AND @mail IS NOT NULL AND NULLIF(Email,'') IS NOT NULL AND Email<>@mail)
    THEN 'Conflict - skipped' WHEN @n=1 THEN 'Existing' ELSE 'New' END;
   IF @action IN ('Existing','New') INSERT @accepted SELECT channel,normalized FROM dbo.CrmIdentityKeys(@mail,@ig,@facebook,@x) WHERE normalized IS NOT NULL;
  END;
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
  -- Do not let a secondary address, conflicting handles or shared inbox choose a person.
  SELECT @matches=COUNT(*),@lead=MIN(l.LeadId) FROM dbo.Leads l WITH(UPDLOCK,HOLDLOCK)
  WHERE l.LeadId=@known OR (@phone IS NOT NULL AND dbo.CrmPhone(l.Phone)=@phone)
   OR EXISTS(SELECT 1 FROM dbo.AIAcquisitionProspects p
     CROSS APPLY dbo.CrmIdentityMatches(p.Email,p.Instagram,p.Facebook,p.[X],NULL,NULL) m
     WHERE p.AIAcquisitionProspectId=@id AND m.leadId=l.LeadId);
  IF EXISTS(SELECT 1 FROM dbo.CrmIdentityMatches(@email,NULL,NULL,NULL,NULL,NULL) WHERE origin='C') SET @matches=2;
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
    -- A rejected row cannot acquire groups, tags or an existing person's profile.
    UPDATE s SET outcome=CONCAT('Duplicate ',CASE k.channel WHEN 'email' THEN 'email address' WHEN 'instagram' THEN 'Instagram handle'
      WHEN 'facebook' THEN 'Facebook handle' ELSE 'X handle' END,' - rejected')
    FROM #staged s CROSS APPLY (
      SELECT TOP(1) f.channel FROM dbo.CrmIdentityKeys(s.email,s.instagram,s.facebook,s.x) f
      WHERE EXISTS(SELECT 1 FROM dbo.CrmIdentityIndex i WHERE i.channel=f.channel AND i.normalized=f.normalized)
       OR EXISTS(SELECT 1 FROM dbo.AIAcquisitionProspects p CROSS APPLY dbo.CrmIdentityKeys(p.Email,p.Instagram,p.Facebook,p.[X]) g
         WHERE g.channel=f.channel AND g.normalized=f.normalized)
      ORDER BY f.channel
    ) k;
    UPDATE j SET ProspectId=matched.ProspectId FROM #staged j CROSS APPLY (
      SELECT TOP(1) p.AIAcquisitionProspectId ProspectId
      FROM dbo.AIAcquisitionProspects p WITH(UPDLOCK,HOLDLOCK)
      WHERE p.AIAcquisitionConfigurationId=@config AND (
        p.IdentityKey=j.identityKey OR (NULLIF(j.email,'') IS NOT NULL AND p.Email=j.email)
        OR (NULLIF(j.externalSourceId,'') IS NOT NULL AND p.Source='CSV_IMPORT' AND p.ExternalSourceId=j.externalSourceId)
        OR (NULLIF(j.email,'') IS NULL AND NULLIF(j.phone,'') IS NOT NULL AND p.Phone=j.phone)
      ) ORDER BY CASE WHEN p.Email=j.email THEN 0 ELSE 1 END,p.AIAcquisitionProspectId
    ) matched WHERE j.outcome IS NULL;
    UPDATE #staged SET outcome='Existing' WHERE ProspectId IS NOT NULL;
    UPDATE #staged SET outcome='Below minimum fit' WHERE outcome IS NULL AND ProspectId IS NULL AND fitScore<@minimum;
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
CREATE OR ALTER PROCEDURE dbo.CrmMatchIncoming
 @email nvarchar(320),@ig nvarchar(500),@fb nvarchar(500),@x nvarchar(500),@lead bigint OUTPUT,@registration bit
AS
BEGIN
 SET NOCOUNT ON;
 DECLARE @n int,@owner bigint,@secondary int;
 SELECT @n=COUNT(DISTINCT leadId),@owner=MIN(leadId),@secondary=MAX(CASE WHEN origin='C' THEN 1 ELSE 0 END)
 FROM dbo.CrmIdentityMatches(@email,@ig,@fb,@x,NULL,NULL);
 IF @registration=1 AND @n>0
   THROW 53801,'This email address or social handle is already registered. Check your details or contact us.',1;
 IF @secondary=1 OR @n>1 OR (@lead IS NOT NULL AND @owner IS NOT NULL AND @lead<>@owner)
   THROW 53801,'Duplicate or conflicting email address or social handle. Review the existing records.',1;
 IF @lead IS NULL SET @lead=@owner;
END;
GO
CREATE OR ALTER PROCEDURE dbo.CRMLead_UpsertFromRoutine
    @Routine NVARCHAR(64),
    @ExternalEventId NVARCHAR(255),
    @Name NVARCHAR(255),
    @Email NVARCHAR(320) = NULL,
    @Phone NVARCHAR(80) = NULL,
    @Facebook NVARCHAR(500) = NULL,
    @Instagram NVARCHAR(500) = NULL,
    @X NVARCHAR(500) = NULL,
    @Source NVARCHAR(100),
    @CampaignId BIGINT = NULL,
    @LandingPageId BIGINT = NULL,
    @WebinarId BIGINT = NULL,
    @SourceDetail NVARCHAR(1000) = NULL,
    @OccurredAt DATETIME2(3) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET @Facebook = NULLIF(LTRIM(RTRIM(@Facebook)), N'');
    SET @Instagram = NULLIF(LTRIM(RTRIM(@Instagram)), N'');
    SET @X = NULLIF(LTRIM(RTRIM(@X)), N'');
    IF LEFT(@Facebook, 1) = N'@' SET @Facebook = NULLIF(STUFF(@Facebook, 1, 1, N''), N'');
    IF LEFT(@Instagram, 1) = N'@' SET @Instagram = NULLIF(STUFF(@Instagram, 1, 1, N''), N'');
    IF LEFT(@X, 1) = N'@' SET @X = NULLIF(STUFF(@X, 1, 1, N''), N'');
    IF @CampaignId IS NULL AND @LandingPageId IS NOT NULL
        SELECT @CampaignId = CampaignId FROM dbo.LandingPages WHERE LandingPageId = @LandingPageId;

    IF @Routine = N'landing_page_registration'
        SET @OccurredAt = SYSUTCDATETIME();
    ELSE
        SET @OccurredAt = COALESCE(@OccurredAt, SYSUTCDATETIME());

    BEGIN TRANSACTION;
    BEGIN TRY
        DECLARE @LeadId BIGINT, @Duplicate BIT = 0, @PersistedOccurredAt DATETIME2(3);
        SELECT @LeadId = LeadId, @PersistedOccurredAt = OccurredAt
        FROM dbo.LeadRoutineEvents WITH (UPDLOCK, HOLDLOCK)
        WHERE Routine = @Routine AND ExternalEventId = @ExternalEventId;
        IF @LeadId IS NOT NULL
        BEGIN
            SET @Duplicate = 1;
            SET @OccurredAt = @PersistedOccurredAt;
        END
        ELSE
        BEGIN
            -- Only new submissions reach this branch. Existing event IDs stay idempotent.
            DECLARE @registration bit=CASE WHEN (@Routine=N'landing_page_registration' AND @LandingPageId IS NOT NULL)
              OR (@Routine=N'webinar_registration' AND @WebinarId IS NOT NULL) THEN 1 ELSE 0 END;
            EXEC dbo.CrmMatchIncoming @Email,@Instagram,@Facebook,@X,@LeadId OUTPUT,@registration;
            IF @LeadId IS NULL AND dbo.CrmPhone(@Phone) IS NOT NULL
                SELECT TOP (1) @LeadId=LeadId FROM dbo.Leads WITH (UPDLOCK,HOLDLOCK)
                WHERE dbo.CrmPhone(Phone)=dbo.CrmPhone(@Phone) ORDER BY LeadId;

            IF @LeadId IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.Leads WHERE
               (LeadId=@LeadId AND NULLIF(@Email,'') IS NOT NULL AND NULLIF(Email,'') IS NOT NULL AND Email<>@Email)
               OR (LeadId<>@LeadId AND (Email=@Email OR dbo.CrmPhone(Phone)=dbo.CrmPhone(@Phone) OR
               (NULLIF(@Instagram,'') IS NOT NULL AND REPLACE(Instagram,'@','')=REPLACE(@Instagram,'@','')))))
                THROW 53801,'Conflicting contact details. Review the existing leads first.',1;
            IF @LeadId IS NULL
            BEGIN
                INSERT dbo.Leads (Name, Email, Phone, Facebook, Instagram, [X], [Source], Status)
                VALUES (@Name, @Email, @Phone, @Facebook, @Instagram, @X, @Source,
                    CASE WHEN @Routine IN (N'landing_page_registration', N'webinar_registration') THEN N'Registered' ELSE N'New' END);
                SET @LeadId = SCOPE_IDENTITY();
            END
            ELSE
                UPDATE dbo.Leads
                SET Name = COALESCE(NULLIF(@Name, N''), Name), Email = COALESCE(@Email, Email),
                    Phone = COALESCE(@Phone, Phone), Facebook = COALESCE(@Facebook, Facebook),
                    Instagram = COALESCE(@Instagram, Instagram), [X] = COALESCE(@X, [X]),
                    [Source] = COALESCE(NULLIF([Source],''),@Source), UpdatedAt = SYSUTCDATETIME()
                WHERE LeadId = @LeadId;

            DECLARE @Identities TABLE (Code NVARCHAR(32) NOT NULL, Username NVARCHAR(255) NOT NULL);
            IF @Facebook IS NOT NULL INSERT @Identities VALUES (N'facebook', LEFT(@Facebook, 255));
            IF @Instagram IS NOT NULL INSERT @Identities VALUES (N'instagram', LEFT(@Instagram, 255));
            IF @X IS NOT NULL INSERT @Identities VALUES (N'x', LEFT(@X, 255));

            UPDATE sa SET LeadId = COALESCE(sa.LeadId, @LeadId), UpdatedAt = SYSUTCDATETIME()
            FROM dbo.SocialAccounts sa
            JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId = sa.SocialPlatformId
            JOIN @Identities i ON i.Code = sp.Code AND
                LOWER(CASE WHEN LEFT(sa.Username, 1) = N'@' THEN STUFF(sa.Username, 1, 1, N'') ELSE sa.Username END) = LOWER(i.Username)
            WHERE sa.LeadId IS NULL OR sa.LeadId = @LeadId;

            INSERT dbo.SocialAccounts (LeadId, SocialPlatformId, PlatformUserId, Username)
            SELECT @LeadId, sp.SocialPlatformId, CONCAT(N'handle:', LOWER(i.Username)), i.Username
            FROM @Identities i
            JOIN dbo.SocialPlatforms sp ON sp.Code = i.Code
            WHERE NOT EXISTS
            (
                SELECT 1 FROM dbo.SocialAccounts existing
                WHERE existing.SocialPlatformId = sp.SocialPlatformId AND
                    (LOWER(CASE WHEN LEFT(existing.Username, 1) = N'@' THEN STUFF(existing.Username, 1, 1, N'') ELSE existing.Username END) = LOWER(i.Username)
                     OR existing.PlatformUserId = CONCAT(N'handle:', LOWER(i.Username)))
            );

            INSERT dbo.LeadRoutineEvents
                (Routine, ExternalEventId, LeadId, CampaignId, LandingPageId, WebinarId, SourceDetail, OccurredAt)
            VALUES
                (@Routine, @ExternalEventId, @LeadId, @CampaignId, @LandingPageId, @WebinarId, @SourceDetail, @OccurredAt);
            IF @Routine = N'landing_page_registration' AND @LandingPageId IS NOT NULL
                UPDATE dbo.LandingPages SET Registrations = Registrations + 1, UpdatedAt = SYSUTCDATETIME()
                WHERE LandingPageId = @LandingPageId;
        END;
        COMMIT TRANSACTION;
        SELECT @LeadId AS LeadId, @Duplicate AS Duplicate, @OccurredAt AS OccurredAt;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO
CREATE OR ALTER PROCEDURE dbo.SocialEvent_Process
    @Channel NVARCHAR(32), @ExternalEventId NVARCHAR(255), @EventType NVARCHAR(100),
    @ExternalUserId NVARCHAR(255) = NULL, @Username NVARCHAR(255) = NULL, @DisplayName NVARCHAR(255) = NULL,
    @Email NVARCHAR(320) = NULL, @Phone NVARCHAR(80) = NULL, @Message NVARCHAR(MAX) = NULL, @PostId NVARCHAR(255) = NULL,
    @CampaignId NVARCHAR(255) = NULL, @AdId NVARCHAR(255) = NULL, @LeadFormId NVARCHAR(255) = NULL,
    @CampaignName NVARCHAR(255) = NULL, @ConversationId NVARCHAR(255) = NULL, @Direction NVARCHAR(16) = N'INBOUND',
    @SourceUrl NVARCHAR(2048) = NULL, @OccurredAt DATETIME2(3), @RawPayload NVARCHAR(MAX), @Qualified BIT,
    @LeadName NVARCHAR(255) = NULL, @InteractionType NVARCHAR(64) = N'POST_INTERACTION', @Intent NVARCHAR(64) = N'OTHER',
    @Sentiment NVARCHAR(20) = N'NEUTRAL', @QualificationJson NVARCHAR(MAX) = NULL, @ScoreDelta INT = 0,
    @IntentConfidence DECIMAL(5,4) = NULL, @CampaignPostId BIGINT = NULL,
    @SourceType NVARCHAR(16) = N'ORGANIC', @RawRetentionDays INT = 7,
    @RequestedLeadId BIGINT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    SET @Channel = LOWER(LTRIM(RTRIM(@Channel)));
    SET @Direction = UPPER(LTRIM(RTRIM(COALESCE(@Direction, N'INBOUND'))));
    SET @InteractionType = UPPER(LTRIM(RTRIM(COALESCE(@InteractionType, N'POST_INTERACTION'))));
    IF @Direction NOT IN (N'INBOUND', N'OUTBOUND') THROW 51120, 'Direction must be INBOUND or OUTBOUND.', 1;
    IF @IntentConfidence IS NOT NULL AND (@IntentConfidence < 0 OR @IntentConfidence > 1) THROW 51121, 'Intent confidence must be between 0 and 1.', 1;

    DECLARE @SocialEventId BIGINT, @SocialInteractionId BIGINT, @LeadId BIGINT, @SocialPlatformId INT;
    DECLARE @LeadCreated BIT = 0, @LeadUpdated BIT = 0, @IdentityKey NVARCHAR(255), @IdentityLeadId BIGINT;
    DECLARE @NextScore INT, @Band NVARCHAR(20), @IsQualified BIT = 0;
    SET @IdentityKey = CASE
        WHEN NULLIF(LTRIM(RTRIM(@ExternalUserId)), N'') IS NOT NULL THEN LTRIM(RTRIM(@ExternalUserId))
        WHEN NULLIF(LTRIM(RTRIM(@Username)), N'') IS NOT NULL THEN CONCAT(N'username:', LOWER(LTRIM(RTRIM(@Username))))
        ELSE NULL
    END;

    BEGIN TRY
        BEGIN TRANSACTION;
        SELECT @SocialPlatformId = SocialPlatformId FROM dbo.SocialPlatforms WHERE Code = @Channel;
        IF @SocialPlatformId IS NULL THROW 51108, 'Unsupported social platform.', 1;
        IF @RequestedLeadId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dbo.Leads WITH (UPDLOCK, HOLDLOCK) WHERE LeadId = @RequestedLeadId)
            THROW 51122, 'Lead not found.', 1;

        SELECT @SocialInteractionId = si.SocialInteractionId, @SocialEventId = si.SocialEventId, @LeadId = si.LeadId
        FROM dbo.SocialInteractions si WITH (UPDLOCK, HOLDLOCK)
        WHERE si.SocialPlatformId = @SocialPlatformId AND si.ExternalInteractionId = @ExternalEventId;
        IF @SocialInteractionId IS NOT NULL
        BEGIN
            IF @RequestedLeadId IS NOT NULL AND @LeadId IS NOT NULL AND @LeadId <> @RequestedLeadId
                THROW 51123, 'The interaction belongs to a different lead.', 1;
            COMMIT TRANSACTION;
            SELECT CAST(1 AS BIT) Duplicate, CAST(0 AS BIT) LeadCreated, CAST(0 AS BIT) LeadUpdated,
                CAST(0 AS BIT) InteractionInserted, @LeadId LeadId, @SocialEventId SocialEventId,
                @SocialInteractionId InteractionId, l.LeadScore, l.LeadTemperature, l.ScoreBand,
                l.ScoreReason, CAST(CASE WHEN COALESCE(l.LeadScore, 0) >= 60 THEN 1 ELSE 0 END AS BIT) Qualified
            FROM (SELECT 1 AS Value) seed LEFT JOIN dbo.Leads l ON l.LeadId = @LeadId;
            RETURN;
        END;

        SELECT @SocialEventId = SocialEventId FROM dbo.SocialEvents WITH (UPDLOCK, HOLDLOCK)
        WHERE Channel = @Channel AND ExternalEventId = @ExternalEventId;
        IF @SocialEventId IS NOT NULL
        BEGIN
            SELECT TOP (1) @LeadId = LeadId FROM dbo.LeadSourceAttribution WHERE SocialEventId = @SocialEventId;
            IF @RequestedLeadId IS NOT NULL AND @LeadId IS NOT NULL AND @LeadId <> @RequestedLeadId
                THROW 51123, 'The interaction belongs to a different lead.', 1;
            SELECT TOP (1) @SocialInteractionId = SocialInteractionId
            FROM dbo.SocialInteractions WHERE SocialEventId = @SocialEventId ORDER BY SocialInteractionId;
            COMMIT TRANSACTION;
            SELECT CAST(1 AS BIT) Duplicate, CAST(0 AS BIT) LeadCreated, CAST(0 AS BIT) LeadUpdated,
                CAST(0 AS BIT) InteractionInserted, @LeadId LeadId, @SocialEventId SocialEventId,
                @SocialInteractionId InteractionId, l.LeadScore, l.LeadTemperature, l.ScoreBand,
                l.ScoreReason, CAST(CASE WHEN COALESCE(l.LeadScore, 0) >= 60 THEN 1 ELSE 0 END AS BIT) Qualified
            FROM (SELECT 1 AS Value) seed LEFT JOIN dbo.Leads l ON l.LeadId = @LeadId;
            RETURN;
        END;

        INSERT dbo.SocialEvents(Channel, ExternalEventId, EventType, ExternalUserId, Username, DisplayName, Email, Phone, Message,
            PostId, CampaignId, AdId, SourceUrl, OccurredAt, RawPayload, LeadFormId, CampaignName, ConversationId, SourceType, RawPayloadExpiresAt)
        VALUES(@Channel, @ExternalEventId, @EventType, @ExternalUserId, @Username, @DisplayName, @Email, @Phone, @Message,
            @PostId, @CampaignId, @AdId, @SourceUrl, @OccurredAt, @RawPayload, @LeadFormId, @CampaignName, @ConversationId, @SourceType,
            DATEADD(DAY, CASE WHEN @RawRetentionDays BETWEEN 1 AND 90 THEN @RawRetentionDays ELSE 7 END, @OccurredAt));
        SET @SocialEventId = SCOPE_IDENTITY();

        IF @Qualified = 1
        BEGIN
            SET @LeadId = @RequestedLeadId;
            IF @IdentityKey IS NOT NULL
                SELECT TOP (1) @IdentityLeadId = sa.LeadId FROM dbo.SocialAccounts sa WITH (UPDLOCK, HOLDLOCK)
                WHERE sa.SocialPlatformId = @SocialPlatformId AND sa.PlatformUserId = @IdentityKey;
            IF @LeadId IS NULL SET @LeadId = @IdentityLeadId;
            ELSE IF @IdentityLeadId IS NOT NULL AND @IdentityLeadId <> @LeadId
                THROW 51123, 'The supplied social identity belongs to a different lead.', 1;

            -- An interaction can belong to a manually entered handle before the
            -- first platform ID arrives. Never choose one of several owners.
            DECLARE @ig nvarchar(500)=CASE WHEN @Channel='instagram' THEN @Username END,
                @fb nvarchar(500)=CASE WHEN @Channel='facebook' THEN @Username END,
                @tw nvarchar(500)=CASE WHEN @Channel IN ('x','twitter') THEN @Username END;
            EXEC dbo.CrmMatchIncoming @Email,@ig,@fb,@tw,@LeadId OUTPUT,0;

            IF @LeadId IS NULL AND (@Email IS NOT NULL OR @Phone IS NOT NULL)
                SELECT TOP (1) @LeadId = LeadId FROM dbo.Leads WITH (UPDLOCK, HOLDLOCK)
                WHERE (@Email IS NOT NULL AND Email = @Email) OR (@Phone IS NOT NULL AND Phone = @Phone) ORDER BY LeadId;

            IF @LeadId IS NULL
            BEGIN
                INSERT dbo.Leads(Name, DisplayName, Email, Phone, SocialUsername, Facebook, Instagram, [X], [Source], Status,
                    LeadScore, LeadTemperature, ScoreBand, LastIntent, ProductServiceInterest, QualificationJson, Budget, PurchaseTimeline,
                    FirstContactAt, LastContactAt)
                VALUES(COALESCE(NULLIF(@LeadName, N''), NULLIF(@DisplayName, N''), NULLIF(@Username, N''), N'Social prospect'),
                    @DisplayName, @Email, @Phone, @Username,
                    CASE WHEN @Channel = N'facebook' THEN @Username END, CASE WHEN @Channel = N'instagram' THEN @Username END,
                    CASE WHEN @Channel = N'x' THEN @Username END, @Channel, N'New', 0, N'COLD', N'COLD', @Intent,
                    JSON_VALUE(@QualificationJson, '$.productService'), @QualificationJson,
                    TRY_CONVERT(DECIMAL(19,4), JSON_VALUE(@QualificationJson, '$.budget')),
                    JSON_VALUE(@QualificationJson, '$.purchaseTimeline'), @OccurredAt, @OccurredAt);
                SET @LeadId = SCOPE_IDENTITY();
                SET @LeadCreated = 1;
            END
            ELSE
            BEGIN
                UPDATE dbo.Leads SET
                    Name = COALESCE(NULLIF(@LeadName, N''), Name), DisplayName = COALESCE(NULLIF(@DisplayName, N''), DisplayName),
                    Email = COALESCE(NULLIF(@Email, N''), Email), Phone = COALESCE(NULLIF(@Phone, N''), Phone),
                    SocialUsername = COALESCE(NULLIF(@Username, N''), SocialUsername),
                    Facebook = CASE WHEN @Channel = N'facebook' THEN COALESCE(NULLIF(@Username, N''), Facebook) ELSE Facebook END,
                    Instagram = CASE WHEN @Channel = N'instagram' THEN COALESCE(NULLIF(@Username, N''), Instagram) ELSE Instagram END,
                    [X] = CASE WHEN @Channel = N'x' THEN COALESCE(NULLIF(@Username, N''), [X]) ELSE [X] END,
                    [Source] = COALESCE(NULLIF([Source], N''), @Channel),
                    LastIntent = CASE WHEN @Direction = N'INBOUND' THEN @Intent ELSE LastIntent END,
                    ProductServiceInterest = COALESCE(ProductServiceInterest, JSON_VALUE(@QualificationJson, '$.productService')),
                    QualificationJson = CASE WHEN @QualificationJson IS NOT NULL THEN @QualificationJson ELSE QualificationJson END,
                    Budget = COALESCE(Budget, TRY_CONVERT(DECIMAL(19,4), JSON_VALUE(@QualificationJson, '$.budget'))),
                    PurchaseTimeline = COALESCE(PurchaseTimeline, JSON_VALUE(@QualificationJson, '$.purchaseTimeline')),
                    FirstContactAt = COALESCE(FirstContactAt, @OccurredAt),
                    LastContactAt = CASE WHEN @Direction = N'INBOUND' THEN @OccurredAt ELSE LastContactAt END,
                    UpdatedAt = SYSUTCDATETIME()
                WHERE LeadId = @LeadId;
                SET @LeadUpdated = 1;
            END;

            IF @IdentityKey IS NOT NULL
            BEGIN
                UPDATE dbo.SocialAccounts SET Username = COALESCE(@Username, Username),
                    DisplayName = COALESCE(@DisplayName, DisplayName), ProfileUrl = COALESCE(@SourceUrl, ProfileUrl),
                    LastVerifiedAt = @OccurredAt, UpdatedAt = SYSUTCDATETIME()
                WHERE SocialPlatformId = @SocialPlatformId AND PlatformUserId = @IdentityKey AND LeadId = @LeadId;
                IF @@ROWCOUNT = 0
                    INSERT dbo.SocialAccounts(LeadId, SocialPlatformId, PlatformUserId, Username, DisplayName, ProfileUrl, LastVerifiedAt)
                    VALUES(@LeadId, @SocialPlatformId, @IdentityKey, @Username, @DisplayName, @SourceUrl, @OccurredAt);
            END;
            INSERT dbo.LeadSourceAttribution(LeadId, SocialEventId, SourceChannel, ExternalUserId, SocialUsername, CampaignId, AdId, PostId, ExternalEventId, FirstTouchAt, LastInteractionAt)
            VALUES(@LeadId, @SocialEventId, @Channel, @ExternalUserId, @Username, @CampaignId, @AdId, @PostId, @ExternalEventId, @OccurredAt, @OccurredAt);
        END;

        INSERT dbo.SocialInteractions(SocialEventId, LeadId, SocialPlatformId, PlatformUserId, PlatformPostId, PlatformConversationId,
            ExternalInteractionId, InteractionType, MessageText, OccurredAt, Direction, Intent, IntentConfidence, Sentiment, ProductService,
            CampaignExternalId, CampaignPostId, CampaignName, AdvertisementId, LeadFormId, SourceType, ResponseStatus, RequiresReview, QualificationJson, ProcessedAt)
        VALUES(@SocialEventId, @LeadId, @SocialPlatformId, @ExternalUserId, @PostId, @ConversationId,
            @ExternalEventId, @InteractionType, @Message, @OccurredAt, @Direction, @Intent, @IntentConfidence, @Sentiment,
            JSON_VALUE(@QualificationJson, '$.productService'), @CampaignId, @CampaignPostId, @CampaignName, @AdId, @LeadFormId, @SourceType,
            CASE WHEN @Direction = N'OUTBOUND' THEN N'SENT' ELSE N'PENDING' END,
            CASE WHEN @Qualified = 0 AND @Intent <> N'OTHER' THEN 1 ELSE 0 END, @QualificationJson, SYSUTCDATETIME());
        SET @SocialInteractionId = SCOPE_IDENTITY();

        IF @ConversationId IS NOT NULL
        BEGIN
            UPDATE dbo.SocialConversations SET LeadId = COALESCE(@LeadId, LeadId), LastMessageAt = @OccurredAt, Direction = @Direction,
                ImportantMessage = @Message, ReferenceUrl = COALESCE(@SourceUrl, ReferenceUrl), UpdatedAt = SYSUTCDATETIME()
            WHERE SocialPlatformId = @SocialPlatformId AND PlatformConversationId = @ConversationId;
            IF @@ROWCOUNT = 0
                INSERT dbo.SocialConversations(LeadId, SocialPlatformId, PlatformConversationId, LastMessageAt, Direction, ImportantMessage, ReferenceUrl)
                VALUES(@LeadId, @SocialPlatformId, @ConversationId, @OccurredAt, @Direction, @Message, @SourceUrl);
        END;
        IF @LeadId IS NOT NULL
            INSERT dbo.LeadActivities(LeadId, ActivityType, Summary, SourceReference, CampaignExternalId, OccurredAt)
            VALUES(@LeadId, @InteractionType, COALESCE(@Message, @Intent), @SourceUrl, @CampaignId, @OccurredAt);

        IF @LeadId IS NOT NULL EXEC dbo.LeadScore_Recalculate @LeadId = @LeadId, @ScoredAt = NULL, @ReturnResult = 0;
        SELECT @NextScore = LeadScore, @Band = ScoreBand FROM dbo.Leads WHERE LeadId = @LeadId;
        SET @IsQualified = CASE WHEN COALESCE(@NextScore, 0) >= 60 THEN 1 ELSE 0 END;

        UPDATE dbo.SocialListenerStatus SET LastReceivedEvent = @OccurredAt, EventsProcessed = EventsProcessed + 1,
            LeadsGenerated = LeadsGenerated + CASE WHEN @LeadCreated = 1 THEN 1 ELSE 0 END, UpdatedAt = SYSUTCDATETIME()
        WHERE Channel = @Channel;
        IF @@ROWCOUNT = 0
            INSERT dbo.SocialListenerStatus(Channel, Status, LastReceivedEvent, EventsProcessed, LeadsGenerated)
            VALUES(@Channel, N'disconnected', @OccurredAt, 1, CASE WHEN @LeadCreated = 1 THEN 1 ELSE 0 END);

        COMMIT TRANSACTION;
        SELECT CAST(0 AS BIT) Duplicate, @LeadCreated LeadCreated, @LeadUpdated LeadUpdated,
            CAST(1 AS BIT) InteractionInserted, @LeadId LeadId, @SocialEventId SocialEventId,
            @SocialInteractionId InteractionId, l.LeadScore, l.LeadTemperature, l.ScoreBand, l.ScoreReason,
            CAST(CASE WHEN COALESCE(l.LeadScore, 0) >= 60 THEN 1 ELSE 0 END AS BIT) Qualified
        FROM (SELECT 1 AS Value) seed LEFT JOIN dbo.Leads l ON l.LeadId = @LeadId;
    END TRY
    BEGIN CATCH
        DECLARE @ErrorNumber INT = ERROR_NUMBER();
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        IF @ErrorNumber IN (2601, 2627)
        BEGIN
            SELECT TOP (1) @SocialInteractionId = si.SocialInteractionId, @SocialEventId = si.SocialEventId, @LeadId = si.LeadId
            FROM dbo.SocialInteractions si
            WHERE si.SocialPlatformId = @SocialPlatformId AND si.ExternalInteractionId = @ExternalEventId;
            IF @SocialInteractionId IS NOT NULL
            BEGIN
                SELECT CAST(1 AS BIT) Duplicate, CAST(0 AS BIT) LeadCreated, CAST(0 AS BIT) LeadUpdated,
                    CAST(0 AS BIT) InteractionInserted, @LeadId LeadId, @SocialEventId SocialEventId,
                    @SocialInteractionId InteractionId, l.LeadScore, l.LeadTemperature, l.ScoreBand,
                    l.ScoreReason, CAST(CASE WHEN COALESCE(l.LeadScore, 0) >= 60 THEN 1 ELSE 0 END AS BIT) Qualified
                FROM (SELECT 1 AS Value) seed LEFT JOIN dbo.Leads l ON l.LeadId = @LeadId;
                RETURN;
            END;
        END;
        THROW;
    END CATCH;
END;
GO
