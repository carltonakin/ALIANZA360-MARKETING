-- Groups belong to one prospecting configuration. The directory deduplicates by email.
SET XACT_ABORT ON;
GO
IF OBJECT_ID(N'dbo.ProspectGroups',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ProspectGroups (
    GroupId int IDENTITY PRIMARY KEY,
    ConfigurationId bigint NOT NULL REFERENCES dbo.AIAcquisitionConfigurations(AIAcquisitionConfigurationId),
    GroupName nvarchar(80) NOT NULL,
    CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
    UNIQUE(ConfigurationId,GroupName)
  );
END;
IF OBJECT_ID(N'dbo.ProspectGroupMembers',N'U') IS NULL
BEGIN
  CREATE TABLE dbo.ProspectGroupMembers (
    GroupId int NOT NULL REFERENCES dbo.ProspectGroups(GroupId),
    ProspectId bigint NOT NULL REFERENCES dbo.AIAcquisitionProspects(AIAcquisitionProspectId),
    AddedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
    PRIMARY KEY(GroupId,ProspectId)
  );
  CREATE INDEX IX_ProspectGroupMembers_ProspectId ON dbo.ProspectGroupMembers(ProspectId,GroupId);
END;
GO

CREATE OR ALTER VIEW dbo.MarketingContactDirectory AS
WITH prospects AS (
  SELECT LOWER(LTRIM(RTRIM(p.Email))) Email,
    COALESCE(NULLIF(p.ContactName,''),p.CompanyName) Name, p.ContactName, p.Source,
    ROW_NUMBER() OVER (PARTITION BY LOWER(LTRIM(RTRIM(p.Email))) ORDER BY p.AIAcquisitionProspectId DESC) rn,
    MAX(CASE WHEN p.OptedOut=1 OR p.Status='DO_NOT_CONTACT'
      OR p.ConsentStatus IN ('DENIED','REVOKED','OPTED_OUT','UNSUBSCRIBED') THEN 1 ELSE 0 END)
      OVER (PARTITION BY LOWER(LTRIM(RTRIM(p.Email)))) Denied
  FROM dbo.AIAcquisitionProspects p WHERE p.Email LIKE '%_@_%._%' AND p.Email NOT LIKE '% %' AND p.Email NOT LIKE '%@%@%'
), blocked AS (
  SELECT DISTINCT LOWER(LTRIM(RTRIM(c.ContactValue))) Email FROM dbo.AIAcquisitionProspectContacts c
    JOIN dbo.AIAcquisitionProspects p ON p.AIAcquisitionProspectId=c.AIAcquisitionProspectId
    WHERE c.ContactType='EMAIL' AND (c.SuppressedAt IS NOT NULL OR p.OptedOut=1 OR p.Status='DO_NOT_CONTACT'
      OR p.ConsentStatus IN ('DENIED','REVOKED','OPTED_OUT','UNSUBSCRIBED'))
)
SELECT COALESCE(l.Email,p.Email) Email, COALESCE(l.Name,p.Name) Name,
  CASE WHEN l.Email IS NULL THEN COALESCE(NULLIF(p.ContactName,''),'there') ELSE l.FirstName END FirstName,
  COALESCE(l.Status,'Prospect') Status,
  CASE WHEN l.Email IS NOT NULL THEN l.Source WHEN p.Source='CSV_IMPORT' THEN 'Prospect import' ELSE p.Source END Source,
  CASE WHEN p.Denied=1 OR b.Email IS NOT NULL THEN 'Suppressed'
    WHEN l.Email IS NOT NULL THEN l.Permission
    WHEN pref.Subscribed=0 THEN 'Unsubscribed'
    WHEN pref.Subscribed=1 THEN 'Subscribed'
    ELSE 'No consent' END Permission
FROM dbo.MarketingEmailAudience l
FULL JOIN (SELECT * FROM prospects WHERE rn=1) p ON p.Email=l.Email
LEFT JOIN dbo.MarketingEmailPreferences pref ON pref.Email=p.Email
LEFT JOIN blocked b ON b.Email=COALESCE(l.Email,p.Email);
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
