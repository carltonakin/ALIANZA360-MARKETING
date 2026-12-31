-- Keep existing intake, scoring and report contracts aligned with the workflow.
SET XACT_ABORT ON;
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
        SELECT LeadId, LeadScore, ScoreBand, IntentScore, EngagementScore, FitScore, RecencyScore,
            SourceScore, ScoreReason, LastScoredAt, CAST(CASE WHEN ScoreBand IN ('WARM','HOT','VERY_HOT') AND ConvertedCustomer=0 THEN 1 ELSE 0 END AS BIT) Qualified
        FROM dbo.Leads WHERE LeadId = @LeadId;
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
        COALESCE(l.LeadScore, 0) LeadScore,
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

CREATE OR ALTER PROCEDURE dbo.CRMReport_LeadTemperature
    @ScoreBand NVARCHAR(20) = NULL, @MinScore INT = NULL, @MaxScore INT = NULL, @Intent NVARCHAR(64) = NULL,
    @Platform NVARCHAR(32) = NULL, @Source NVARCHAR(100) = NULL, @CampaignId BIGINT = NULL,
    @StartDate DATETIME2(3) = NULL, @EndDate DATETIME2(3) = NULL, @Search NVARCHAR(255) = NULL,
    @Sort NVARCHAR(40) = N'temperature_asc', @Page INT = 1, @PageSize INT = 25
AS
BEGIN
    SET NOCOUNT ON;
    ;WITH Bands AS
    (
        SELECT Temperature, SortOrder FROM (VALUES (N'COLD', 1), (N'WARM', 2), (N'HOT', 3), (N'VERY_HOT', 4), (N'CUSTOMER', 5)) valueset(Temperature, SortOrder)
    ),
    Filtered AS
    (
        SELECT * FROM dbo.CRMReport_FilteredLeads(@ScoreBand, @MinScore, @MaxScore, @Intent, @Platform, @Source, @CampaignId, @StartDate, @EndDate, @Search)
    ),
    Total AS (SELECT COUNT_BIG(*) TotalLeads FROM Filtered)
    SELECT b.Temperature, COUNT_BIG(f.LeadId) LeadCount, t.TotalLeads,
        CAST(CASE WHEN t.TotalLeads = 0 THEN 0 ELSE COUNT_BIG(f.LeadId) * 100.0 / t.TotalLeads END AS DECIMAL(6,2)) Percentage
    FROM Bands b CROSS JOIN Total t LEFT JOIN Filtered f ON UPPER(f.ScoreBand) = b.Temperature
    GROUP BY b.Temperature, b.SortOrder, t.TotalLeads
    ORDER BY b.SortOrder;
END;
GO

CREATE OR ALTER PROCEDURE dbo.CRMReport_LeadIntents
    @ScoreBand NVARCHAR(20) = NULL, @MinScore INT = NULL, @MaxScore INT = NULL, @Intent NVARCHAR(64) = NULL,
    @Platform NVARCHAR(32) = NULL, @Source NVARCHAR(100) = NULL, @CampaignId BIGINT = NULL,
    @StartDate DATETIME2(3) = NULL, @EndDate DATETIME2(3) = NULL, @Search NVARCHAR(255) = NULL,
    @Sort NVARCHAR(40) = N'lead_count_desc', @Page INT = 1, @PageSize INT = 25
AS
BEGIN
    SET NOCOUNT ON;
    SELECT f.Intent, COUNT_BIG(*) LeadCount, CAST(AVG(CAST(f.LeadScore AS DECIMAL(10,2))) AS DECIMAL(10,2)) AverageLeadScore,
        SUM(CASE WHEN UPPER(f.ScoreBand) IN (N'HOT',N'VERY_HOT') THEN 1 ELSE 0 END) HotLeadCount,
        SUM(CASE WHEN UPPER(f.ScoreBand) IN (N'WARM',N'HOT',N'VERY_HOT') THEN 1 ELSE 0 END) QualifiedLeadCount,
        MAX(f.LastInteractionDate) MostRecentInteractionDate
    FROM dbo.CRMReport_FilteredLeads(@ScoreBand, @MinScore, @MaxScore, @Intent, @Platform, @Source, @CampaignId, @StartDate, @EndDate, @Search) f
    GROUP BY f.Intent
    ORDER BY
        CASE WHEN @Sort = N'intent_asc' THEN f.Intent END ASC,
        CASE WHEN @Sort = N'average_score_desc' THEN AVG(CAST(f.LeadScore AS DECIMAL(10,2))) END DESC,
        CASE WHEN @Sort = N'recent_desc' THEN MAX(f.LastInteractionDate) END DESC,
        COUNT_BIG(*) DESC, f.Intent ASC;
END;
GO

CREATE OR ALTER PROCEDURE dbo.CRMReport_LeadSources
    @ScoreBand NVARCHAR(20) = NULL, @MinScore INT = NULL, @MaxScore INT = NULL, @Intent NVARCHAR(64) = NULL,
    @Platform NVARCHAR(32) = NULL, @Source NVARCHAR(100) = NULL, @CampaignId BIGINT = NULL,
    @StartDate DATETIME2(3) = NULL, @EndDate DATETIME2(3) = NULL, @Search NVARCHAR(255) = NULL,
    @Sort NVARCHAR(40) = N'lead_count_desc', @Page INT = 1, @PageSize INT = 25
AS
BEGIN
    SET NOCOUNT ON;
    SELECT f.Source, COUNT_BIG(*) LeadCount, CAST(AVG(CAST(f.LeadScore AS DECIMAL(10,2))) AS DECIMAL(10,2)) AverageScore,
        SUM(CASE WHEN UPPER(f.ScoreBand) IN (N'HOT',N'VERY_HOT') THEN 1 ELSE 0 END) HotLeads,
        SUM(CASE WHEN UPPER(f.ScoreBand) IN (N'WARM',N'HOT',N'VERY_HOT') THEN 1 ELSE 0 END) QualifiedLeads,
        SUM(CASE WHEN UPPER(f.ScoreBand) = N'WARM' THEN 1 ELSE 0 END) WarmLeads,
        SUM(CASE WHEN UPPER(f.ScoreBand) = N'COLD' THEN 1 ELSE 0 END) ColdLeads
    FROM dbo.CRMReport_FilteredLeads(@ScoreBand, @MinScore, @MaxScore, @Intent, @Platform, @Source, @CampaignId, @StartDate, @EndDate, @Search) f
    GROUP BY f.Source
    ORDER BY
        CASE WHEN @Sort = N'source_asc' THEN f.Source END ASC,
        CASE WHEN @Sort = N'average_score_desc' THEN AVG(CAST(f.LeadScore AS DECIMAL(10,2))) END DESC,
        COUNT_BIG(*) DESC, f.Source ASC;
END;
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
          AND (@MinScore IS NULL OR l.LeadScore >= @MinScore) AND (@MaxScore IS NULL OR l.LeadScore <= @MaxScore)
          AND (@Intent IS NULL OR UPPER(COALESCE(l.LastIntent, N'OTHER')) = UPPER(@Intent))
          AND (@Search IS NULL OR c.Name LIKE N'%' + @Search + N'%')
    ),
    LeadSet AS (SELECT DISTINCT CampaignId, LeadId FROM FilteredAttribution WHERE LeadId IS NOT NULL),
    LeadMetrics AS
    (
        SELECT ls.CampaignId, COUNT_BIG(*) TotalLeads, CAST(AVG(CAST(l.LeadScore AS DECIMAL(10,2))) AS DECIMAL(10,2)) AverageLeadScore,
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

CREATE OR ALTER PROCEDURE dbo.CRMReport_HotLeads
    @ScoreBand NVARCHAR(20) = NULL, @MinScore INT = NULL, @MaxScore INT = NULL, @Intent NVARCHAR(64) = NULL,
    @Platform NVARCHAR(32) = NULL, @Source NVARCHAR(100) = NULL, @CampaignId BIGINT = NULL,
    @StartDate DATETIME2(3) = NULL, @EndDate DATETIME2(3) = NULL, @Search NVARCHAR(255) = NULL,
    @Sort NVARCHAR(40) = N'score_desc', @Page INT = 1, @PageSize INT = 25
AS
BEGIN
    SET NOCOUNT ON;
    SET @Page = CASE WHEN @Page < 1 THEN 1 ELSE @Page END;
    SET @PageSize = CASE WHEN @PageSize < 1 THEN 25 WHEN @PageSize > 500 THEN 500 ELSE @PageSize END;
    SELECT f.LeadId, f.LeadName, f.InstagramUsername, f.FacebookUsername, f.XUsername, f.OtherSocialUsernames,
        f.LeadScore Score, f.Intent, f.LatestMessage, f.LastInteractionDate, f.CampaignId, f.Campaign, f.Source,
        f.Platform, f.ScoreBand Temperature, COUNT_BIG(*) OVER() TotalCount
    FROM dbo.CRMReport_FilteredLeads(@ScoreBand, @MinScore, @MaxScore, @Intent, @Platform, @Source, @CampaignId, @StartDate, @EndDate, @Search) f
    WHERE UPPER(f.ScoreBand) IN (N'HOT',N'VERY_HOT')
    ORDER BY
        CASE WHEN @Sort = N'name_asc' THEN f.LeadName END ASC,
        CASE WHEN @Sort = N'last_interaction_desc' THEN f.LastInteractionDate END DESC,
        CASE WHEN @Sort = N'intent_asc' THEN f.Intent END ASC,
        f.LeadScore DESC, f.LastInteractionDate DESC, f.LeadId DESC
    OFFSET (@Page - 1) * @PageSize ROWS FETCH NEXT @PageSize ROWS ONLY;
END;
GO

CREATE OR ALTER PROCEDURE dbo.AIAcquisitionProspect_Convert @AIAcquisitionProspectId BIGINT
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @ConfigurationId BIGINT, @LeadId BIGINT, @CompanyName NVARCHAR(255), @ContactName NVARCHAR(255),
        @Email NVARCHAR(320), @Phone NVARCHAR(80), @Facebook NVARCHAR(500), @Instagram NVARCHAR(500), @X NVARCHAR(500),
        @Source NVARCHAR(64), @ExternalSourceId NVARCHAR(255), @QualificationJson NVARCHAR(MAX), @Duplicate BIT=0,
        @Status NVARCHAR(32), @Responded BIT, @OptedOut BIT, @FitScore INT, @ConversionCriteriaJson NVARCHAR(MAX),
        @ConversionEventId NVARCHAR(255), @LeadName NVARCHAR(255), @SourceDetail NVARCHAR(1000), @KnownLeadId BIGINT;
    BEGIN TRY
    BEGIN TRANSACTION;
    SELECT @ConfigurationId=AIAcquisitionConfigurationId, @LeadId=ConvertedLeadId, @CompanyName=CompanyName,
        @ContactName=ContactName, @Email=Email, @Phone=Phone, @Facebook=Facebook, @Instagram=Instagram, @X=[X],
        @Source=[Source], @ExternalSourceId=ExternalSourceId, @QualificationJson=QualificationJson,
        @Status=[Status], @Responded=Responded, @OptedOut=OptedOut, @FitScore=FitScore
    FROM dbo.AIAcquisitionProspects WITH (UPDLOCK,HOLDLOCK) WHERE AIAcquisitionProspectId=@AIAcquisitionProspectId;
    IF @ConfigurationId IS NULL THROW 52605, 'AI Acquisition prospect was not found.', 1;
    IF @LeadId IS NOT NULL SET @Duplicate=1;
    ELSE
    BEGIN
        SELECT @ConversionCriteriaJson=ConversionCriteriaJson FROM dbo.AIAcquisitionConfigurations
        WHERE AIAcquisitionConfigurationId=@ConfigurationId;
        IF @Status=N'DO_NOT_CONTACT' OR @OptedOut=1
            THROW 52607, 'Do-not-contact prospects cannot be converted.', 1;
        IF COALESCE(TRY_CONVERT(BIT,JSON_VALUE(@ConversionCriteriaJson,'$.requireEngagement')),1)=1 AND
           @Responded=0 AND @Status NOT IN (N'ENGAGED',N'QUALIFYING',N'QUALIFIED',N'CONVERSION_READY',N'HUMAN_HANDOFF') AND
           NOT (@Source=N'LANDING_PAGE' AND COALESCE(TRY_CONVERT(BIT,JSON_VALUE(@ConversionCriteriaJson,'$.allowLandingRegistration')),1)=1)
            THROW 52608, 'Prospect does not meet engagement or registration conversion criteria.', 1;
        IF @FitScore<COALESCE(TRY_CONVERT(INT,JSON_VALUE(@ConversionCriteriaJson,'$.minimumFitScore')),0)
            THROW 52609, 'Prospect is below the configured conversion fit score.', 1;
        SET @ConversionEventId=CONCAT(N'acquisition-prospect:',@AIAcquisitionProspectId);
        SET @LeadName=COALESCE(NULLIF(@ContactName,N''),@CompanyName);
        SET @SourceDetail=CONCAT(N'Configuration ',@ConfigurationId,N'; source ',@Source,N'; external ',COALESCE(@ExternalSourceId,N''));
        IF @Source IN (N'EXISTING_CRM',N'INACTIVE_LEADS',N'LANDING_PAGE',N'INSTAGRAM_INBOUND',N'FACEBOOK_INBOUND') AND
           LEFT(@ExternalSourceId,5)=N'lead:'
            SET @KnownLeadId=TRY_CONVERT(BIGINT,SUBSTRING(@ExternalSourceId,6,250));
        IF EXISTS(SELECT 1 FROM dbo.CrmProspectLink WHERE ProspectId=@AIAcquisitionProspectId AND LeadId IS NULL)
            THROW 53401,'Resolve the identity conflict in Leads before handoff.',1;
        SELECT @KnownLeadId=COALESCE(LeadId,@KnownLeadId) FROM dbo.CrmProspectLink WHERE ProspectId=@AIAcquisitionProspectId;
        IF @KnownLeadId IS NOT NULL AND EXISTS (SELECT 1 FROM dbo.Leads WITH (UPDLOCK,HOLDLOCK) WHERE LeadId=@KnownLeadId)
        BEGIN
            SET @LeadId=@KnownLeadId;
            SET @Duplicate=1;
            IF NOT EXISTS (SELECT 1 FROM dbo.LeadRoutineEvents WITH (UPDLOCK,HOLDLOCK)
                           WHERE Routine=N'ai_acquisition_conversion' AND ExternalEventId=@ConversionEventId)
                INSERT dbo.LeadRoutineEvents(Routine,ExternalEventId,LeadId,SourceDetail,OccurredAt)
                VALUES(N'ai_acquisition_conversion',@ConversionEventId,@LeadId,@SourceDetail,SYSUTCDATETIME());
        END
        ELSE
        BEGIN
            DECLARE @Result TABLE (LeadId BIGINT, Duplicate BIT, OccurredAt DATETIME2(3));
            INSERT @Result EXEC dbo.CRMLead_UpsertFromRoutine
                @Routine=N'ai_acquisition_conversion',
                @ExternalEventId=@ConversionEventId,
                @Name=@LeadName, @Email=@Email, @Phone=@Phone,
                @Facebook=@Facebook, @Instagram=@Instagram, @X=@X, @Source=N'AI Acquisition',
                @CampaignId=NULL, @LandingPageId=NULL, @WebinarId=NULL,
                @SourceDetail=@SourceDetail,
                @OccurredAt=NULL;
            SELECT TOP (1) @LeadId=LeadId, @Duplicate=Duplicate FROM @Result;
        END;
        UPDATE dbo.AIAcquisitionProspects SET ConvertedLeadId=@LeadId, [Status]=N'CONVERTED_TO_LEAD', UpdatedAt=SYSUTCDATETIME()
        WHERE AIAcquisitionProspectId=@AIAcquisitionProspectId;
        UPDATE dbo.AIAcquisitionConversations SET LeadId=@LeadId WHERE AIAcquisitionProspectId=@AIAcquisitionProspectId AND LeadId IS NULL;
        IF NOT EXISTS (SELECT 1 FROM dbo.LeadActivities WITH (UPDLOCK,HOLDLOCK)
                       WHERE ActivityType=N'AI_ACQUISITION_CONVERSION' AND SourceReference=CONCAT(N'acquisition:prospect:',@AIAcquisitionProspectId))
            INSERT dbo.LeadActivities(LeadId,ActivityType,Summary,SourceReference,OccurredAt)
            VALUES(@LeadId,N'AI_ACQUISITION_CONVERSION',CONCAT(N'Converted acquisition prospect: ',@CompanyName),
                CONCAT(N'acquisition:prospect:',@AIAcquisitionProspectId),SYSUTCDATETIME());
        INSERT dbo.LeadActivities(LeadId,ActivityType,Summary,SourceReference,OccurredAt)
        SELECT @LeadId,N'AI_ACQUISITION_CONVERSATION',
            LEFT(CONCAT(conversation.Direction,N' ',conversation.Channel,N': ',conversation.Message),2000),
            CONCAT(N'acquisition:conversation:',conversation.AIAcquisitionConversationId),conversation.OccurredAt
        FROM dbo.AIAcquisitionConversations conversation
        WHERE conversation.AIAcquisitionProspectId=@AIAcquisitionProspectId AND
              conversation.DeliveryStatus IN (N'RECEIVED',N'SENT') AND
              NOT EXISTS (SELECT 1 FROM dbo.LeadActivities activity WITH (UPDLOCK,HOLDLOCK)
                          WHERE activity.ActivityType=N'AI_ACQUISITION_CONVERSATION' AND
                                activity.SourceReference=CONCAT(N'acquisition:conversation:',conversation.AIAcquisitionConversationId));
        EXEC dbo.LeadScore_Recalculate @LeadId=@LeadId, @ScoredAt=NULL, @ReturnResult=0;
    END;
    COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
    SELECT prospect.AIAcquisitionProspectId ProspectId, @LeadId LeadId, @Duplicate Duplicate,
        lead.LeadScore, lead.ScoreBand, prospect.[Status]
    FROM dbo.AIAcquisitionProspects prospect JOIN dbo.Leads lead ON lead.LeadId=@LeadId
    WHERE prospect.AIAcquisitionProspectId=@AIAcquisitionProspectId;
END;
GO

CREATE OR ALTER PROCEDURE dbo.SocialLead_Create
    @Name NVARCHAR(255),
    @Email NVARCHAR(320),
    @Phone NVARCHAR(80) = NULL,
    @Facebook NVARCHAR(500) = NULL,
    @Instagram NVARCHAR(500) = NULL,
    @X NVARCHAR(500) = NULL,
    @Source NVARCHAR(100) = N'Manual',
    @EstimatedValue DECIMAL(19,4) = 0,
    @LastIntent NVARCHAR(64) = NULL,
    @CrmNotes NVARCHAR(MAX) = NULL,
    @LastIntentProvided BIT = 0,
    @CrmNotesProvided BIT = 0
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @LeadId BIGINT;

    BEGIN TRY
        BEGIN TRANSACTION;
        SELECT TOP (1) @LeadId = LeadId
        FROM dbo.Leads WITH (UPDLOCK, HOLDLOCK)
        WHERE (NULLIF(@Email,'') IS NOT NULL AND Email = @Email) OR (dbo.CrmPhone(@Phone) IS NOT NULL AND dbo.CrmPhone(Phone)=dbo.CrmPhone(@Phone))
            OR (NULLIF(@Instagram,'') IS NOT NULL AND REPLACE(Instagram,'@','')=REPLACE(@Instagram,'@',''))
        ORDER BY LeadId;
        IF @LeadId IS NOT NULL AND EXISTS (SELECT 1 FROM dbo.Leads WHERE
          (LeadId=@LeadId AND NULLIF(Email,'') IS NOT NULL AND NULLIF(@Email,'') IS NOT NULL AND Email<>@Email)
          OR (LeadId<>@LeadId AND (Email=@Email OR dbo.CrmPhone(Phone)=dbo.CrmPhone(@Phone)
          OR (NULLIF(@Instagram,'') IS NOT NULL AND REPLACE(Instagram,'@','')=REPLACE(@Instagram,'@','')))))
          THROW 53401,'Conflicting contact details. Review the existing leads first.',1;

        IF @LeadId IS NULL
        BEGIN
            INSERT dbo.Leads
                (Name, Email, Phone, SocialUsername, Facebook, Instagram, [X], [Source],
                 EstimatedValue, Status, LastIntent, CrmNotes)
            VALUES
                (@Name, @Email, @Phone, COALESCE(@Instagram, @Facebook, @X),
                 @Facebook, @Instagram, @X, @Source, @EstimatedValue, N'New',
                 CASE WHEN @LastIntentProvided = 1 THEN @LastIntent ELSE NULL END,
                 CASE WHEN @CrmNotesProvided = 1 THEN @CrmNotes ELSE NULL END);
            SET @LeadId = SCOPE_IDENTITY();
        END
        ELSE
        BEGIN
            UPDATE dbo.Leads
            SET Name = @Name, Email=COALESCE(NULLIF(@Email,''),Email),
                Phone = COALESCE(NULLIF(@Phone,''),Phone),
                SocialUsername = COALESCE(@Instagram, @Facebook, @X),
                Facebook = COALESCE(NULLIF(@Facebook,''),Facebook),
                Instagram = COALESCE(NULLIF(@Instagram,''),Instagram),
                [X] = COALESCE(NULLIF(@X,''),[X]),
                [Source] = COALESCE(NULLIF([Source],''),@Source),
                EstimatedValue = @EstimatedValue,
                LastIntent = CASE WHEN @LastIntentProvided = 1 THEN @LastIntent ELSE LastIntent END,
                CrmNotes = CASE WHEN @CrmNotesProvided = 1 THEN @CrmNotes ELSE CrmNotes END,
                UpdatedAt = SYSUTCDATETIME()
            WHERE LeadId = @LeadId;
        END;
        COMMIT TRANSACTION;

        SELECT LeadId, Name, Email, Phone, SocialUsername, Facebook, Instagram, [X],
               COALESCE(NULLIF([Source], N''), N'Manual') AS SourceChannel,
               Status, EstimatedValue AS Value, LeadScore, LeadTemperature, LastIntent,
               CrmNotes, CreatedAt, UpdatedAt
        FROM dbo.Leads WHERE LeadId = @LeadId;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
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
            SELECT TOP (1) @LeadId = LeadId FROM dbo.Leads WITH (UPDLOCK, HOLDLOCK)
            WHERE (@Email IS NOT NULL AND Email = @Email) OR (@Phone IS NOT NULL AND dbo.CrmPhone(Phone)=dbo.CrmPhone(@Phone))
            ORDER BY LeadId;

            IF @LeadId IS NULL AND (@Facebook IS NOT NULL OR @Instagram IS NOT NULL OR @X IS NOT NULL)
                SELECT TOP (1) @LeadId = sa.LeadId
                FROM dbo.SocialAccounts sa WITH (UPDLOCK, HOLDLOCK)
                JOIN dbo.SocialPlatforms sp ON sp.SocialPlatformId = sa.SocialPlatformId
                WHERE sa.LeadId IS NOT NULL AND
                    ((sp.Code = N'facebook' AND @Facebook IS NOT NULL AND
                        LOWER(CASE WHEN LEFT(sa.Username, 1) = N'@' THEN STUFF(sa.Username, 1, 1, N'') ELSE sa.Username END) = LOWER(@Facebook)) OR
                     (sp.Code = N'instagram' AND @Instagram IS NOT NULL AND
                        LOWER(CASE WHEN LEFT(sa.Username, 1) = N'@' THEN STUFF(sa.Username, 1, 1, N'') ELSE sa.Username END) = LOWER(@Instagram)) OR
                     (sp.Code = N'x' AND @X IS NOT NULL AND
                        LOWER(CASE WHEN LEFT(sa.Username, 1) = N'@' THEN STUFF(sa.Username, 1, 1, N'') ELSE sa.Username END) = LOWER(@X)))
                ORDER BY sa.SocialAccountId;

            IF @LeadId IS NULL
                SELECT TOP (1) @LeadId = LeadId FROM dbo.Leads WITH (UPDLOCK, HOLDLOCK)
                WHERE (@Facebook IS NOT NULL AND LOWER(CASE WHEN LEFT(Facebook, 1) = N'@' THEN STUFF(Facebook, 1, 1, N'') ELSE Facebook END) = LOWER(@Facebook)) OR
                      (@Instagram IS NOT NULL AND LOWER(CASE WHEN LEFT(Instagram, 1) = N'@' THEN STUFF(Instagram, 1, 1, N'') ELSE Instagram END) = LOWER(@Instagram)) OR
                      (@X IS NOT NULL AND LOWER(CASE WHEN LEFT([X], 1) = N'@' THEN STUFF([X], 1, 1, N'') ELSE [X] END) = LOWER(@X))
                ORDER BY LeadId;

            IF @LeadId IS NOT NULL AND EXISTS(SELECT 1 FROM dbo.Leads WHERE
               (LeadId=@LeadId AND NULLIF(@Email,'') IS NOT NULL AND NULLIF(Email,'') IS NOT NULL AND Email<>@Email)
               OR (LeadId<>@LeadId AND (Email=@Email OR dbo.CrmPhone(Phone)=dbo.CrmPhone(@Phone) OR
               (NULLIF(@Instagram,'') IS NOT NULL AND REPLACE(Instagram,'@','')=REPLACE(@Instagram,'@','')))))
                THROW 53401,'Conflicting contact details. Review the existing leads first.',1;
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
