using System.Text.RegularExpressions;
using AwesomeAssertions;

namespace UniOver.ArchitectureTests;

/// <summary>
/// A publicação não pode terminar "verde" sem publicar, nem falhar em silêncio. Estas regras vigiam o workflow: os
/// pré-requisitos são conferidos ANTES de migrar (sem o hook do Render o banco não avança), a falta do hook é falha, o aviso
/// de falha é uma issue escrita só por um job sem segredos nem ações de terceiros, e toda ação continua fixada por SHA.
/// </summary>
public partial class DeployWorkflowTests
{
    [GeneratedRegex(@"^  (?<name>[a-z][a-z0-9_-]*):\s*$", RegexOptions.Multiline | RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 500)]
    private static partial Regex JobHeader();

    [GeneratedRegex(@"uses:\s*(?<action>\S+)", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 500)]
    private static partial Regex UsesLine();

    /// <summary>O texto de um job (do nome dele até o começo do próximo), só dentro de <c>jobs:</c>.</summary>
    private static string Job(string name)
    {
        var text = Workflow();
        var jobs = text.IndexOf("\njobs:\n", StringComparison.Ordinal);
        jobs.Should().BeGreaterThan(0);
        var headers = JobHeader().Matches(text).Where(m => m.Index > jobs).ToList();
        var index = headers.FindIndex(m => m.Groups["name"].Value == name);
        index.Should().BeGreaterThanOrEqualTo(0, $"o workflow precisa do job {name}");
        var start = headers[index].Index;
        var end = index + 1 < headers.Count ? headers[index + 1].Index : text.Length;
        return text[start..end];
    }

    /// <summary>The text of the step with this <c>id</c>, up to the next step of the same job.</summary>
    private static string Step(string job, string id)
    {
        var text = Job(job);
        var marker = text.IndexOf($"\n        id: {id}\n", StringComparison.Ordinal);
        marker.Should().BeGreaterThan(0, $"the {job} job needs the step {id}");
        var start = text.LastIndexOf("\n      - ", marker, StringComparison.Ordinal);
        var end = text.IndexOf("\n      - ", marker, StringComparison.Ordinal);
        return text[start..(end < 0 ? text.Length : end)];
    }

    /// <summary>The version stage of gate runs only on the production branch and never in the alert drill.</summary>
    private const string VersionStage = "\n        if: steps.ref.outputs.ref == github.ref_name && !inputs.alert_drill\n";

    [Fact]
    public void ThePrerequisites_AreCheckedFirstInTheMigrateJob_BeforeAnythingTouchesTheDatabase()
    {
        var migrate = Job("migrate");

        var check = migrate.IndexOf("- name: Conferir os pré-requisitos da publicação", StringComparison.Ordinal);
        check.Should().BeGreaterThan(0);
        check.Should().BeLessThan(migrate.IndexOf("actions/checkout", StringComparison.Ordinal), "é o primeiro passo do job");
        check.Should().BeLessThan(migrate.IndexOf("bash scripts/migrate-all.sh", StringComparison.Ordinal));
        var step = migrate[check..migrate.IndexOf("actions/checkout", StringComparison.Ordinal)];
        step.Should().Contain("secrets.RENDER_DEPLOY_HOOK_URL").And.Contain("secrets.NEON_OWNER_CONNECTION");
        step.Should().Contain("exit \"$missing\"", "a ausência de qualquer um dos dois falha o job");
        Job("migrate").Should().Contain("environment: production", "os dois segredos são do ambiente production");
    }

    [Fact]
    public void AMissingHook_IsAFailure_NeverAWarningThatLeavesTheRunGreen()
    {
        var deploy = Job("deploy");

        deploy.Should().NotContain("deployed=false", "não existe mais o caminho \"migrou mas não publicou\"");
        deploy.Should().NotContain("::warning::o segredo RENDER_DEPLOY_HOOK_URL");
        var guard = deploy.IndexOf("if [ -z \"$HOOK_URL\" ]", StringComparison.Ordinal);
        guard.Should().BeGreaterThan(0);
        deploy[guard..deploy.IndexOf("\n          fi", guard, StringComparison.Ordinal)].Should().Contain("::error::").And.Contain("exit 1");
        Workflow().Should().Contain("deployed=true");
    }

    [Fact]
    public void TheFailureNotice_IsAnIssueWrittenByOneJobThatHasNoSecretsAndNoThirdPartyActions()
    {
        var notify = Job("notify");

        notify.Should().Contain("issues: write");
        notify.Should().NotContain("contents:", "o aviso não lê nem escreve o código");
        notify.Should().NotContain("uses:", "só o gh que já vem no runner: nenhuma ação de terceiros no job que escreve em issues");
        notify.Should().NotContain("secrets.", "o token do próprio workflow basta");
        notify.Should().NotContain("persist-credentials").And.NotContain("checkout");
        foreach (var job in new[] { "gate", "image", "migrate", "deploy", "dast", "release", "sign_agent_manifest", "publish", "launcher_build", "launcher", "web-assets", "windows-installer" })
        {
            Regex.IsMatch(notify, @"needs: \[[^\]]*\b" + job + @"\b", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).Should().BeTrue($"o aviso precisa esperar o job {job}");
        }

        notify.Should().Contain(
            "\n    if: ${{ always() && (needs.gate.result == 'failure' || inputs.alert_drill || needs.gate.outputs.ref == github.ref_name && (contains(needs.*.result, 'failure') || needs.deploy.outputs.alert_open != 'false' || github.run_attempt > 1)) }}\n",
            "it runs after a failure of any stage or job, in the drill, and on the production branch unless a first attempt succeeded with no alert open");
        Step("deploy", "alert").Should().Contain("if: needs.gate.outputs.kind == 'continuous' && steps.hook.outputs.deployed == 'true'",
            "only a continuous deploy that went live may report that no alert is open");
        Job("deploy").Should().Contain("alert_open: ${{ steps.alert.outputs.open }}");

        // gate, channel and version are stages of one job: each result still reaches the notice, and a failure keeps its name.
        Job("gate").Should().Contain("channel_result: ${{ steps.ref.outcome }}")
            .And.Contain("version_result: ${{ steps.version.outcome }}")
            .And.Contain("failed_stage: ${{ steps.gate.outcome != 'success' && 'gate' || steps.ref.outcome != 'success' && 'channel' || 'version' }}");
        Step("gate", "version").Should().Contain(VersionStage);
        notify.Should().Contain("VERSION_RESULT: ${{ needs.gate.outputs.version_result }}")
            .And.Contain("CHANNEL_RESULT: ${{ needs.gate.outputs.channel_result }}")
            .And.Contain("FAILED_STAGE: ${{ needs.gate.outputs.failed_stage }}")
            .And.Contain("[ \"$GATE_RESULT\" = \"failure\" ] && failed=\"$failed ${FAILED_STAGE:-gate}\"")
            .And.Contain("IMAGE_RESULT: ${{ needs.image.result }}")
            .And.Contain("[ \"$IMAGE_RESULT\" = \"failure\" ] && failed=\"$failed image\"", "a failed build is named in the notice");
        notify.Should().Contain("title=\"Deploy failed\"").And.Contain("gh issue close");
        notify.Should().Contain("body=\"@$MENTION ", "a menção é o que faz o GitHub notificar o dono, na abertura e em cada comentário");
        notify.Should().Contain("github.repository_owner");
    }

    [Fact]
    public void TheAlertDrill_NeverPublishes_NorTouchesTheRealIssue()
    {
        Step("gate", "new").Should().Contain(VersionStage, "o ensaio pula a etapa version e, com ela, tudo o que publica");
        Job("gate").Should().Contain("\n      publish: ${{ steps.new.outputs.publish }}\n", "only the step the drill skips can allow a publication");
        Job("migrate").Should().Contain("\n    needs: gate\n    if: needs.gate.outputs.publish == 'true'\n");
        Workflow().Should().Contain("inputs.alert_drill && 'deploy-alert-drill' || 'deploy-production'", "o ensaio não toma o lugar de uma publicação na fila");
        Job("alert-drill").Should().NotContain("secrets.").And.NotContain("environment:");
        Job("notify").Should().Contain("title=\"Deploy alert drill\"", "the drill uses another issue and never comments on or closes the real one");
        Job("notify").Should().Contain("legacy_title=\"Ensaio do alerta de publicação\"", "the drill only looks up drill titles");
    }

    /// <summary>
    /// The image job is not in the <c>needs</c> of migrate (skipped in the <c>off</c> mode, it would skip the whole chain), so
    /// a step of migrate holds the database until the image is ready.
    /// </summary>
    [Fact]
    public void TheMigration_WaitsForTheImage_WhenTheHostPullsItFromTheRegistry()
    {
        var migrate = Job("migrate");
        var wait = Step("migrate", "image");

        migrate.Should().Contain("\n    needs: gate\n    if: needs.gate.outputs.publish == 'true'\n", "with no status function in the condition, a failed gate skips the job");
        wait.Should().Contain("\n        if: needs.gate.outputs.image == 'registry'\n").And.Contain("\n        run: bash .github/scripts/wait-for-image.sh\n");
        wait.Should().NotContain("continue-on-error", "a failed or missing image stops the job");
        migrate.IndexOf(wait, StringComparison.Ordinal).Should().BeLessThan(migrate.IndexOf("bash scripts/migrate-all.sh", StringComparison.Ordinal),
            "a failed build must not leave the database ahead of the code");
        Job("gate").Should().Contain("\n      image: ${{ steps.image.outputs.image }}\n", "the mode migrate reads is the one the gate decided");
    }

    [Fact]
    public void TheImageJob_ReadsNoSecret_AndIsTheOnlyOneThatWritesPackages()
    {
        var image = Job("image");

        image.Should().Contain("\n    needs: gate\n    if: needs.gate.outputs.image_build == 'true'\n");
        image.Should().Contain("packages: write");
        Regex.Matches(Workflow(), "packages: write", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).Should().ContainSingle("no other job may push or delete an image");
        Workflow().Should().NotContain("write-all", "it would give every job the packages too");
        Regex.IsMatch(image, @"\bsecrets\b", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).Should().BeFalse("the build runs third-party code and the image is public: the workflow token is enough");
        image.Should().NotContain("environment:", "the secrets of production stay out of its reach");
    }

    [Fact]
    public void ARunThatOnlyBuildsTheImage_NeverReachesMigrate()
    {
        var step = Step("gate", "new");

        step.Should().Contain("IMAGE_ONLY: ${{ inputs.image_only && 'true' || 'false' }}");
        var guard = step.IndexOf("if [ \"${IMAGE_ONLY:-false}\" = true ]; then", StringComparison.Ordinal);
        guard.Should().BeGreaterThan(0);
        guard.Should().BeLessThan(step.IndexOf("publish=true", StringComparison.Ordinal), "it is decided before anything can allow a publication");
        step[guard..step.IndexOf("\n          fi", guard, StringComparison.Ordinal)].Should().Contain("echo \"publish=false\" >> \"$GITHUB_OUTPUT\"").And.Contain("exit 0");
        Job("gate").Should().Contain("\n      publish: ${{ steps.new.outputs.publish }}\n");
        Job("migrate").Should().Contain("\n    if: needs.gate.outputs.publish == 'true'\n", "an image alone does not allow the migration");
        Workflow().Should().Contain("inputs.image_only && !inputs.alert_drill && 'deploy-image-only' ||", "it does not take the place of a publication in the queue");

        var notify = Job("notify");
        var leaves = notify.IndexOf("if [ \"$IMAGE_ONLY\" = true ]; then", StringComparison.Ordinal);
        leaves.Should().BeGreaterThan(0);
        leaves.Should().BeLessThan(notify.IndexOf("gh issue", StringComparison.Ordinal), "it publishes nothing, so it neither opens nor closes the issue");
    }

    [Fact]
    public void ACommonPush_EntersTheProductionQueueOnlyInContinuousMode()
    {
        var text = Workflow();
        var start = text.IndexOf("\nconcurrency:\n", StringComparison.Ordinal);
        start.Should().BeGreaterThan(0);
        var concurrency = text[start..text.IndexOf("\njobs:\n", StringComparison.Ordinal)];

        concurrency.Should().Contain(
            $"github.event_name == 'push' && !{QueueTriage} && {ContinuousOff} && format('deploy-skip-{{0}}', github.run_id)",
            "no modo release, cada push sem o prefixo de release recebe seu próprio grupo; no modo contínuo todo push entra na fila da produção");
        concurrency.Should().Contain("\n  cancel-in-progress: false\n").And.Contain("\n  queue: max\n",
            "as publicações devem esperar a vez sem substituir execuções em andamento ou pendentes");
        Job("gate").Should().Contain($"PRODUCTION_QUEUE: \"${{{{ {QueueTriage} || {ContinuousOn} }}}}\"",
            "o gate recebe a mesma triagem do grupo para impedir a publicação fora da fila");
    }

    /// <summary>A triagem do grupo de concorrência, repetida no env do job gate.</summary>
    private const string QueueTriage =
        "startsWith(github.event.head_commit.message, 'chore: release ')";

    /// <summary>A condição do modo contínuo (a variável DEPLOY_MODE): o grupo só pula no modo release, o gate só enfileira tudo no modo contínuo.</summary>
    private const string ContinuousOff = "(vars.DEPLOY_MODE || 'release') != 'continuous'";
    private const string ContinuousOn = "(vars.DEPLOY_MODE || 'release') == 'continuous'";

    /// <summary>
    /// Espelho em C# do startsWith do GitHub, que ignora maiúsculas e minúsculas, mais a condição do modo contínuo.
    /// O gate valida o assunto depois da triagem.
    /// </summary>
    [Theory]
    [InlineData("chore: release 0.78.4", "release", true)]
    [InlineData("chore: release 10.20.300", "release", true)]
    [InlineData("chore: release 0.79.0\n\nCorpo qualquer.", "release", true)]
    [InlineData("chore: release 0.79.0\n\nreviewed-by: someone", "release", true)]
    [InlineData("chore: release 0.79.0\r\n\r\nCorpo com CRLF e versão 0.79.0+build.7.", "release", true)]
    [InlineData("Chore: Release 0.78.4", "release", true)]
    [InlineData("chore: release 0.78.4-rc.1", "release", true)]
    [InlineData("CHORE: RELEASE 0.78.4-RC.1", "release", true)]
    [InlineData("chore: release 0.78.4+build.7", "release", true)]
    [InlineData("fix(web): stabilize browser scenarios", "release", false)]
    [InlineData("fix(web): stabilize browser scenarios\n\nchore: release 0.79.0", "release", false)]
    [InlineData("chore: releases 0.78.4", "release", false)]
    [InlineData("fix(web): stabilize browser scenarios", "continuous", true)]
    [InlineData("chore: releases 0.78.4", "continuous", true)]
    [InlineData("chore: release 0.78.4", "continuous", true)]
    public void OnlyReleasePrefixOrContinuousMode_EnterTheProductionQueue(string message, string mode, bool production)
    {
        var triage = message.StartsWith("chore: release ", StringComparison.OrdinalIgnoreCase) || mode == "continuous";

        triage.Should().Be(production);
    }

    [Fact]
    public void TheContinuousCiGuard_CoversEveryPublishingPath_BeforeMigrate()
    {
        var version = Job("gate");

        var verify = version.IndexOf("- name: Conferir a versão da publicação", StringComparison.Ordinal);
        var record = version.IndexOf("- name: Registrar que este push exige o ci-ok verde", StringComparison.Ordinal);
        record.Should().BeGreaterThan(verify, "o guarda vem depois de decidir se há publicação e de conferir a versão");
        var step = Step("gate", "ci");
        step.Should().Contain("id: ci", "ci_required vem da conclusão deste passo");
        step.Should().Contain("steps.new.outputs.publish == 'true'", "push comum, release e execução manual publicam por aqui");
        step.Should().Contain("(vars.DEPLOY_MODE || 'release') == 'continuous'", "no modo release o comportamento não muda");
        step.Should().NotContain("release_commit", "um assunto `chore: release` não dispensa o CI verde");
        version.Should().Contain("ci_required: ${{ steps.ci.conclusion == 'success' }}");
        version.Should().Contain("\n      publish: ${{ steps.new.outputs.publish }}\n", "migrate is released by the version stage, not by the first stage");
        Step("gate", "new").Should().Contain(VersionStage, "only the production branch decides a version to publish");

        // The wait itself runs in migrate, after the bundle build (which overlaps the CI run) and before applying.
        var migrate = Job("migrate");
        migrate.Should().Contain("\n    needs: gate\n").And.Contain("\n    if: needs.gate.outputs.publish == 'true'\n");
        var build = migrate.IndexOf("bash scripts/build-bundles.sh", StringComparison.Ordinal);
        var wait = migrate.IndexOf("bash .github/scripts/wait-for-ci.sh", StringComparison.Ordinal);
        var apply = migrate.IndexOf("bash scripts/migrate-all.sh", StringComparison.Ordinal);
        build.Should().BeGreaterThan(0);
        wait.Should().BeGreaterThan(build, "the build overlaps the CI run");
        apply.Should().BeGreaterThan(wait, "nothing touches the database before the CI is green");
    }

    /// <summary>
    /// "Re-run failed jobs" reuses the outputs of the gate job from the first attempt, so the CI approval it holds can be
    /// stale: a newer CI attempt on the same commit may have turned red. Each step that changes production asks again.
    /// </summary>
    [Theory]
    [InlineData("migrate", "bash scripts/migrate-all.sh")]
    [InlineData("deploy", "id: hook")]
    public void TheContinuousCiGuard_IsCheckedAgainRightBeforeEachStepThatChangesProduction(string name, string marker)
    {
        var job = Job(name);

        var target = job.IndexOf(marker, StringComparison.Ordinal);
        target.Should().BeGreaterThan(0, $"the {name} job has the step that changes production");
        var stepStart = job.LastIndexOf("\n      - ", target, StringComparison.Ordinal);
        var previousStart = job.LastIndexOf("\n      - ", stepStart - 1, StringComparison.Ordinal);
        previousStart.Should().BeGreaterThan(0, "a step must come right before it");
        var previous = job[previousStart..stepStart];
        previous.Should().Contain("bash .github/scripts/wait-for-ci.sh", "the CI approval is checked again right before production changes");
        previous.Should().Contain(ContinuousOn, "release mode keeps its behaviour");
        job.Should().Contain("actions: read", "the query reads the runs and jobs of ci.yml");
    }

    [Fact]
    public void TheCiQuery_UsesTheActionsReadPermission_NotChecksRead()
    {
        foreach (var name in new[] { "migrate", "deploy" })
        {
            var job = Job(name);
            job.Should().Contain("actions: read", $"{name} lê as execuções, os jobs e os artefatos do ci.yml");
            job.Should().NotContain("checks: read", "o ci-ok é lido da execução do ci.yml, não da API de check-runs do commit");
        }

        Job("gate").Should().NotContain("wait-for-ci.sh", "gate só registra a exigência; quem consulta o CI é migrate");
    }

    [Fact]
    public void TheFailureNotice_ClosesTheIssueOnlyWhenTheJobsThatOpenedItSucceeded()
    {
        var notify = Job("notify");

        notify.Should().Contain("# alert-clearable:begin").And.Contain("# alert-clearable:end");
        notify.Should().Contain("if ! issue=$(gh issue view \"$number\" --json author,body,comments); then", "a failed read keeps the alert open");
        notify.Should().Contain("alert_can_close \"$number\" \"${pairs[@]}\" \"gate:$GATE_RESULT\" \"channel:$CHANNEL_RESULT\" \"image:$IMAGE_RESULT\"");
    }

    [Fact]
    public void EveryProductionRefTheWorkflowAccepts_HasAPushTriggeredCi()
    {
        var channelRefs = Regex.Match(Step("gate", "ref"), @"case ""\$ref"" in (?<refs>[a-z|]+\))", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).Groups["refs"].Value.TrimEnd(')').Split('|');
        channelRefs.Should().BeEquivalentTo(["main", "develop", "homolog"]);
        Step("gate", "ref").Should().Contain("git show refs/remotes/origin/main:apps/agent/tools/update-channel.json", "the production branch is read from main, whatever branch was pushed");
        var ci = File.ReadAllText(Path.GetFullPath(Path.Combine(ModuleDiscovery.ApiRoot, "..", "..", ".github", "workflows", "ci.yml")));
        var push = ci[ci.IndexOf("\n  push:\n", StringComparison.Ordinal)..];
        var pushBranches = Regex.Match(push, @"branches: \[(?<b>[^\]]*)\]", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).Groups["b"].Value
            .Split(',', StringSplitOptions.TrimEntries);

        pushBranches.Should().Contain(channelRefs, "o deploy contínuo espera o ci-ok do push na branch de produção: sem push de CI nela a espera estoura o prazo");
    }

    [Fact]
    public void OnlyTheNoticeJobWritesToIssues_AndOnlyReleaseJobsWriteToContents()
    {
        var text = Workflow();

        Regex.Matches(text, "issues: write", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).Should().ContainSingle();
        foreach (var job in new[] { "gate", "image", "migrate", "deploy", "dast", "launcher_build", "launcher", "notify" })
        {
            Job(job).Should().NotContain("contents: write", $"o job {job} não escreve no repositório");
        }

        Job("release").Should().Contain("contents: write");
        Job("sign_agent_manifest").Should().Contain("contents: write");
        Job("publish").Should().Contain("contents: write");
        Job("web-assets").Should().Contain("contents: write");
        text[..text.IndexOf("\njobs:\n", StringComparison.Ordinal)].Should().Contain("contents: read").And.NotContain("write");
    }

    [Fact]
    public void TheRelease_StaysDraftUntilBothLauncherAssetsAreUploadedAndVerified()
    {
        var release = Job("release");
        var build = Job("launcher_build");
        var launcher = Job("launcher");

        build.Should().Contain("needs: [deploy, gate]").And.Contain("needs.deploy.outputs.deployed == 'true'")
            .And.Contain("needs.gate.outputs.kind == 'release'", "the launcher is built only when a release is published");
        build.Should().NotContain("secrets.", "the build runs third-party code, so only the job that signs may read the key");
        launcher.Should().Contain("needs: [deploy, gate, launcher_build]").And.Contain("needs.deploy.outputs.deployed == 'true'")
            .And.Contain("needs.gate.outputs.kind == 'release'", "o launcher só existe em publicação de release");
        launcher.Should().Contain("actions/upload-artifact@").And.Contain("name: launcher-assets");
        release.Should().Contain("needs: [deploy, launcher, gate]").And.Contain("actions/download-artifact@")
            .And.Contain("name: launcher-assets")
            .And.Contain("needs.gate.outputs.kind == 'release'", "o Release só existe em publicação de release");
        string[] commands =
        [
            "sha256sum --check --strict uniover-launcher.apk.sha256",
            "gh release create \"$tag\" \"${target[@]}\" --draft",
            "gh release upload \"$tag\" launcher-assets/uniover-launcher.apk launcher-assets/uniover-launcher.apk.sha256 --clobber",
            "gh release download \"$tag\"",
            "sha256sum uniover-launcher.apk | cmp - uniover-launcher.apk.sha256",
        ];
        var previous = -1;
        foreach (var command in commands)
        {
            var position = release.IndexOf(command, StringComparison.Ordinal);
            position.Should().BeGreaterThan(previous, $"o comando {command} precisa ocorrer nesta ordem");
            previous = position;
        }

        Job("gate").Should().Contain("\n      kind: ${{ steps.new.outputs.kind }}\n", "the kind both jobs read comes from the version stage");
        release.Should().NotContain("--draft=false", "quem publica é o job publish, depois do manifesto");
    }

    [Fact]
    public void TheRelease_IsPublishedOnlyAfterTheManifestIsAttachedToTheDraft()
    {
        var sign = Job("sign_agent_manifest");
        var publish = Job("publish");

        sign.Should().Contain("needs: release").And.NotContain("--draft=false");
        string[] steps =
        [
            "release-publish.sh inspect agent-manifest",
            """
            if [ "$DRAFT" != "true" ]; then
              echo "signed=false" >> "$GITHUB_OUTPUT"
              exit 0
            fi
            """.Replace("\n", "\n          ", StringComparison.Ordinal),
            "sign_agent_manifest.py activation)",
            "if: steps.sign.outputs.signed == 'true'",
            // The second signature goes up first, when it exists, and the manifest last.
            "for name in uniover-agent-manifest.mldsa65 uniover-agent-manifest.json; do\n",
            "if [ \"$name\" = uniover-agent-manifest.mldsa65 ] && [ ! -f \"agent-manifest/$name\" ]; then continue; fi\n",
            "gh release upload \"$tag\" \"agent-manifest/$name\" --clobber\n",
            "cmp \"agent-manifest/$name\" \"release-manifest/$name\"\n",
            "\n          done\n",
            "if: steps.release.outputs.draft == 'false'",
            "sign_agent_manifest.py verify",
        ];
        var previous = -1;
        foreach (var step in steps)
        {
            var position = sign.IndexOf(step, StringComparison.Ordinal);
            position.Should().BeGreaterThan(previous, $"o passo {step} precisa ocorrer nesta ordem");
            previous = position;
        }

        publish.Should().Contain("needs: [release, sign_agent_manifest]")
            .And.Contain("if: needs.release.result == 'success' && needs.sign_agent_manifest.result == 'success'")
            .And.Contain("SIGNED: ${{ needs.sign_agent_manifest.outputs.signed }}")
            .And.Contain("release-publish.sh publish")
            .And.NotContain("secrets.")
            .And.NotContain("always()")
            .And.NotContain("continue-on-error");
        Regex.Matches(Workflow(), @"release-publish\.sh publish", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1)).Should().ContainSingle();
        Job("web-assets").Should().Contain("needs: publish").And.Contain("needs.publish.result == 'success'");
    }

    [Fact]
    public void TheFailureNotice_CountsEachPublishingJobAsItsOwnItem()
    {
        var notify = Job("notify");
        var start = notify.IndexOf("pairs=(", StringComparison.Ordinal);
        start.Should().BeGreaterThan(0);
        var line = notify[start..notify.IndexOf(")\n", start, StringComparison.Ordinal)]["pairs=(".Length..];

        // Cada item é "job:$RESULTADO" entre aspas, separado por espaço: dois itens colados viram um só no shell.
        string[] jobs = ["version", "migrate", "deploy", "dast", "release", "sign-agent-manifest", "publish", "launcher-build", "launcher", "web-assets", "windows-installer"];
        var expected = jobs.Select(job => $"\"{job}:${job.Replace('-', '_').ToUpperInvariant()}_RESULT\"");
        line.Split(' ').Should().Equal(expected);
        notify.Should().Contain($"required={jobs.Length}");
        notify.Should().Contain("""
            if [ "$KIND" = continuous ]; then
              required=4
            fi
            """.Replace("\n", "\n          ", StringComparison.Ordinal),
            "no deploy contínuo a cadeia do Release é pulada de propósito: só a cadeia principal conta");
        notify.Should().Contain("[ \"$succeeded\" -eq \"$required\" ]", "a issue só fecha com todos os jobs da cadeia do modo em sucesso");
    }

    [Fact]
    public void EveryActionIsPinnedToACommitSha()
    {
        var uses = UsesLine().Matches(Workflow()).Select(m => m.Groups["action"].Value).ToList();

        uses.Should().NotBeEmpty();
        uses.Should().OnlyContain(action => IsPinned(action) || IsLocalWorkflow(action),
            "ação por tag ou ramo muda sem revisão; a pinagem por SHA é a regra do repositório (só um workflow reutilizável do próprio repositório dispensa o SHA)");
    }

    [Fact]
    public void OnlyWorkflowsOfThisRepositoryMayBeReferencedWithoutAnSha()
    {
        // A exceção é estreita: `./.github/workflows/<arquivo>.yml` que EXISTE neste repositório. Ação ou workflow externo (mesmo
        // com `..`, outro diretório, subpasta ou sem a extensão) continua exigindo o SHA.
        IsLocalWorkflow("./.github/workflows/web-assets.yml").Should().BeTrue();
        IsLocalWorkflow("./.github/workflows/nao-existe.yml").Should().BeFalse();
        IsLocalWorkflow("./.github/workflows/../../fora.yml").Should().BeFalse();
        IsLocalWorkflow("./.github/actions/x").Should().BeFalse();
        IsLocalWorkflow("./.github/workflows/sub/web-assets.yml").Should().BeFalse();
        IsLocalWorkflow("octo/repo/.github/workflows/web-assets.yml@main").Should().BeFalse();
        IsLocalWorkflow("actions/checkout@v4").Should().BeFalse();
        IsPinned("actions/checkout@v4").Should().BeFalse();
        IsPinned("octo/repo/.github/workflows/x.yml@3d3c42e5aac5ba805825da76410c181273ba90b1").Should().BeTrue();
    }

    private static bool IsPinned(string action) =>
        Regex.IsMatch(action, "^[\\w.-]+/[\\w./-]+@[0-9a-f]{40}$", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));

    /// <summary>Referência local a um workflow reutilizável do próprio repositório: <c>./.github/workflows/&lt;arquivo&gt;.yml</c>, que existe.</summary>
    private static bool IsLocalWorkflow(string action)
    {
        var match = Regex.Match(action, "^\\./\\.github/workflows/(?<file>[\\w][\\w.-]*\\.ya?ml)$", RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
        return match.Success
            && !match.Groups["file"].Value.Contains("..", StringComparison.Ordinal)
            && File.Exists(Path.GetFullPath(Path.Combine(ModuleDiscovery.ApiRoot, "..", "..", ".github", "workflows", match.Groups["file"].Value)));
    }
}
