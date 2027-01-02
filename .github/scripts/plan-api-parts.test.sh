#!/usr/bin/env bash
# Casos da seleção de partes de integração da API (plan-api-parts.sh).
# Uso: bash .github/scripts/plan-api-parts.test.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/plan-api-parts.sh"
failures=0
total=0

all_parts="training,training-b,identity,identity-b,identity-c,tv,tv-b,tv-c,tv-d,pc-control,pc-control-b,devices,devices-b,devices-c,shopping,agent-protocol,guards,edge,rest"

work="$here/.tmp-plan-api-parts-test-$$"
mkdir "$work"
# Só os arquivos que este teste cria; a pasta sai vazia, sem exclusão recursiva.
trap 'rm -f "$work/output" "$work/partitions.json" "$work/Sample.cs"; rmdir "$work"' EXIT

matrix_of() {
  local csv="$1"
  if [ -z "$csv" ]; then
    printf '{"include":[]}'
  else
    jq -cn --arg csv "$csv" '{include: ($csv | split(",") | map({name: .}))}' | tr -d '\r'
  fi
}

# split_parts <in_api|in_matrix> <parts, comma-separated>: the ones the `api` job runs, or the ones left to the matrix.
split_parts() {
  local where part out=""
  for part in ${2//,/ }; do
    case "$part" in agent-protocol|guards) where="in_api" ;; *) where="in_matrix" ;; esac
    if [ "$where" = "$1" ]; then out+="${out:+,}$part"; fi
  done
  printf '%s' "$out"
}

# check <partes esperadas separadas por vírgula> <descrição> [arquivos...]
check() {
  local expected_parts="$1" label="$2"
  shift 2
  local expected_has="true" expected_api expected_matrix output actual_has actual_parts actual_api actual_matrix
  expected_api="$(split_parts in_api "$expected_parts")"
  expected_matrix="$(split_parts in_matrix "$expected_parts")"
  if [ -z "$expected_matrix" ]; then
    expected_has="false"
  fi
  expected_matrix="$(matrix_of "$expected_matrix")"
  total=$((total + 1))

  if [ "$#" -eq 0 ]; then
    output="$(env -u GITHUB_OUTPUT -u PARTITIONS_FILE bash "$script" </dev/null)"
  else
    output="$(printf '%s\n' "$@" | env -u GITHUB_OUTPUT -u PARTITIONS_FILE bash "$script")"
  fi

  actual_has="$(printf '%s\n' "$output" | sed -n 's/^has_parts=//p' | tail -n1)"
  actual_parts="$(printf '%s\n' "$output" | sed -n 's/^parts=//p' | tail -n1)"
  actual_api="$(printf '%s\n' "$output" | sed -n 's/^api_parts=//p' | tail -n1)"
  actual_matrix="$(printf '%s\n' "$output" | sed -n 's/^api_matrix=//p' | tail -n1)"

  if [ "$actual_has" = "$expected_has" ] && [ "$actual_parts" = "$expected_parts" ] && [ "$actual_api" = "$expected_api" ] && [ "$actual_matrix" = "$expected_matrix" ]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label"
    echo "       esperado: has_parts=$expected_has parts=$expected_parts api_parts=$expected_api api_matrix=$expected_matrix"
    echo "       obtido:   has_parts=$actual_has parts=$actual_parts api_parts=$actual_api api_matrix=$actual_matrix"
    failures=$((failures + 1))
  fi
}

# Nenhum arquivo
check "" "nenhum arquivo (stdin vazio)"
check "" "apenas linhas vazias e CRLF" "" $'\r'

# Mudança fora da API
check "" "mudança apenas no web" "apps/web/src/app/app.ts" "apps/web/package.json"
check "" "mudança apenas no agent" "apps/agent/src/uniover_agent/main.py"
check "" "mudança em documentação, versão e scripts de release" \
  "README.md" "VERSION" "adr/0024-modulo-shopping.md" ".github/scripts/release-gate.sh"

# Módulo único
check "tv,tv-b,tv-c,tv-d,agent-protocol,guards" "módulo único: código de produção de TV" \
  "apps/api/src/Modules/Tv/UniOver.Modules.Tv/Adapters/TvPresenceListener.cs"
check "tv,tv-b,tv-c,tv-d" "módulo único: teste de integração de TV" \
  "apps/api/tests/UniOver.IntegrationTests/Tv/TvLinkRebindRaceTests.cs"
check "tv,tv-b,tv-c,tv-d" "módulo único: teste unitário de TV" \
  "apps/api/tests/UniOver.Modules.Tv.Tests/Adapters/TvPresenceListenerTests.cs"
check "training,training-b,agent-protocol,guards" "módulo único: Training" \
  "apps/api/src/Modules/Training/UniOver.Modules.Training/Features/Sessions/StartSession.cs"
check "identity,identity-b,identity-c" "módulo único: teste de Identity" \
  "apps/api/tests/UniOver.Modules.Identity.Tests/UserTests.cs"
check "$all_parts" "Identity de produção é compartilhado: roda todas as partes" \
  "apps/api/src/Modules/Identity/UniOver.Modules.Identity/Domain/User.cs"
check "shopping,agent-protocol,guards" "módulo único: Shopping" \
  "apps/api/src/Modules/Shopping/UniOver.Modules.Shopping/Domain/ShoppingCategories.cs"
check "shopping" "módulo único: contrato embutido de Shopping" \
  "contracts/shopping/categories.json"
check "pc-control,pc-control-b,agent-protocol,guards" "módulo único: PcControl em Devices não puxa o restante de devices" \
  "apps/api/src/Modules/Devices/UniOver.Modules.Devices/Features/PcControl/PcRtc.cs" \
  "apps/api/tests/UniOver.IntegrationTests/Devices/PcControl/PcRtcTests.cs"
check "devices,devices-b,devices-c" "módulo único: teste de integração de Beacons em Devices não puxa pc-control" \
  "apps/api/tests/UniOver.IntegrationTests/Devices/Beacons/BeaconTests.cs"
check "edge" "parte edge isolada: teste de Edge" \
  "apps/api/tests/UniOver.IntegrationTests/Edge/RateLimitTests.cs"
check "guards,edge,rest" "parte guards isolada: teste de Guards" \
  "apps/api/tests/UniOver.IntegrationTests/Guards/RouteGuardTests.cs"
check "guards,edge,rest" "helper de Guards (GuardHost) roda guards, edge e rest" \
  "apps/api/tests/UniOver.IntegrationTests/Guards/GuardHost.cs"
check "guards,edge,rest" "helper novo em Guards roda guards, edge e rest" \
  "apps/api/tests/UniOver.IntegrationTests/Guards/NovoHelper.cs"
check "guards,edge,rest" "teste de Guards roda guards, edge e rest" \
  "apps/api/tests/UniOver.IntegrationTests/Guards/RouteGuardTests.cs"
check "training,training-b,identity,identity-b,identity-c,guards" "mapa de permissões de Training roda training, identity e guards" \
  "apps/api/tests/UniOver.IntegrationTests/Training/TrainingPermissionMap.cs"
check "$all_parts" "fixture compartilhada de Identity (IdentityApp) roda todas as partes" \
  "apps/api/tests/UniOver.IntegrationTests/Identity/IdentityApp.cs"
check "training,training-b,identity,identity-b,identity-c,tv,tv-b,tv-c,tv-d,guards" "mapa de permissões de TV roda identity, training, tv e guards" \
  "apps/api/tests/UniOver.IntegrationTests/Tv/TvPermissionMap.cs"
check "guards,edge,rest" "testes de Guards e Edge rodam guards, edge e rest" \
  "apps/api/tests/UniOver.IntegrationTests/Guards/RouteGuardTests.cs" \
  "apps/api/tests/UniOver.IntegrationTests/Edge/RateLimitTests.cs"
check "tv,tv-b,tv-c,tv-d,agent-protocol,guards" "módulo único: arquivo do módulo TV roda a varredura de rotas" \
  "apps/api/src/Modules/Tv/UniOver.Modules.Tv/TvModule.cs"

check "edge,rest" "helper de TestModule, usado por Edge, roda edge e rest" \
  "apps/api/tests/UniOver.IntegrationTests/TestModule/TestModuleDbContext.cs"

# Vários módulos
check "training,training-b,tv,tv-b,tv-c,tv-d,agent-protocol,guards" "vários módulos: TV e Training em ordem canônica e sem repetição" \
  "apps/api/src/Modules/Tv/UniOver.Modules.Tv/TvModule.cs" \
  "apps/web/src/app/app.ts" \
  "apps/api/src/Modules/Training/UniOver.Modules.Training/TrainingModule.cs" \
  "apps/api/tests/UniOver.IntegrationTests/Tv/TvApp.cs"
check "identity,identity-b,identity-c,pc-control,pc-control-b,shopping,agent-protocol,guards" "vários módulos: teste de Identity, PcControl e Shopping" \
  "apps/api/tests/UniOver.IntegrationTests/Shopping/ShoppingEndpointsTests.cs" \
  "apps/api/src/Modules/Devices/UniOver.Modules.Devices/Features/PcControl/PcMessages.cs" \
  "apps/api/tests/UniOver.Modules.Identity.Tests/IdentityModuleTests.cs"
check "pc-control,pc-control-b,devices,devices-b,devices-c,agent-protocol,guards" "código comum interno de Devices seleciona pc-control e devices" \
  "apps/api/src/Modules/Devices/UniOver.Modules.Devices/Domain/Agent.cs"
check "pc-control,pc-control-b,devices,devices-b,devices-c,agent-protocol,guards" "rota nova em módulo também confere o contrato OpenAPI" \
  "apps/api/src/Modules/Devices/UniOver.Modules.Devices/Features/Agents/AgentTokenCheckEndpoint.cs"

check "$all_parts" "fixture compartilhada de Devices (TransportApp) roda todas as partes"   "apps/api/tests/UniOver.IntegrationTests/Devices/Transport/TransportApp.cs"
check "$all_parts" "fixture compartilhada de Devices (DevicesApp) roda todas as partes"   "apps/api/tests/UniOver.IntegrationTests/Devices/Pairing/DevicesApp.cs"
check "$all_parts" "fixture compartilhada de Devices (FakeAgent) roda todas as partes"   "apps/api/tests/UniOver.IntegrationTests/Devices/Transport/FakeAgent.cs"
check "$all_parts" "fixture compartilhada de Devices (SseReader) roda todas as partes"   "apps/api/tests/UniOver.IntegrationTests/Devices/Transport/SseReader.cs"
check "$all_parts" "padrão seguro: teste novo em pasta de Devices sem partição roda todas"   "apps/api/tests/UniOver.IntegrationTests/Devices/Novo/NovoTests.cs"
check "devices,devices-b,devices-c" "teste na raiz de Devices continua só em devices"   "apps/api/tests/UniOver.IntegrationTests/Devices/AgentOutageTests.cs"
check "agent-protocol,edge,rest" "teste do contrato roda agent-protocol, edge e rest, que usam RepositoryRoot" \
  "apps/api/tests/UniOver.IntegrationTests/AgentProtocol/OpenApiContractTests.cs"

# Código compartilhado / infra da API -> todas as partes
check "$all_parts" "compartilhado: Directory.Packages.props" "apps/api/Directory.Packages.props"
check "$all_parts" "compartilhado: SharedKernel" "apps/api/src/UniOver.SharedKernel/DomainError.cs"
check "$all_parts" "compartilhado: BuildingBlocks" "apps/api/src/UniOver.BuildingBlocks.Web/Security/CspMiddleware.cs"
check "$all_parts" "compartilhado: Host" "apps/api/src/UniOver.Host/Program.cs"
check "$all_parts" "compartilhado: migration dentro de módulo" \
  "apps/api/src/Modules/Tv/UniOver.Modules.Tv/Persistence/Migrations/20261204000000_Init.cs"
check "$all_parts" "compartilhado: projeto Contracts entre módulos" \
  "apps/api/src/Modules/Devices/UniOver.Modules.Devices.Contracts/Agents/IAgentGateway.cs"
check "$all_parts" "compartilhado: infraestrutura de IntegrationTests" \
  "apps/api/tests/UniOver.IntegrationTests/Infrastructure/PostgresFixture.cs"
check "$all_parts" "compartilhado: schema do agente embutido (envelope)" "contracts/agent/envelope.schema.json"
check "$all_parts" "compartilhado: schema do agente embutido (mensagem)" "contracts/agent/messages/tv.state.v1.schema.json"
check "$all_parts" "compartilhado: modules.json embutido no Host" "modules.json"
check "agent-protocol" "paridade: openapi.json só roda agent-protocol" "contracts/http/openapi.json"
check "edge,rest" "paridade: boot-variants.json roda edge e rest" "contracts/boot-variants.json"
check "agent-protocol" "paridade: exemplos do agente só rodam agent-protocol" "contracts/agent/examples/valid/x.json"
check "" "fora do escopo: asyncapi.yaml do agente" "contracts/agent/asyncapi.yaml"
check "$all_parts" "compartilhado: api-partitions.json" ".github/scripts/api-partitions.json"
check "$all_parts" "compartilhado: run-api-tests.sh" ".github/scripts/run-api-tests.sh"
check "$all_parts" "compartilhado: check-api-parts.sh" ".github/scripts/check-api-parts.sh"
check "$all_parts" "compartilhado: plan-api-parts.sh" ".github/scripts/plan-api-parts.sh"
check "$all_parts" "compartilhado: ci.yml" ".github/workflows/ci.yml"
check "$all_parts" "compartilhado misturado com módulo único roda todas" \
  "apps/api/src/Modules/Tv/UniOver.Modules.Tv/TvModule.cs" \
  "apps/api/Directory.Packages.props"
check "$all_parts" "padrão seguro: módulo novo em apps/api ainda sem mapeamento roda todas" \
  "apps/api/src/Modules/NovoModulo/Endpoint.cs"

# Renomear: os dois caminhos chegam ao planejador (origem e destino)
check "tv,tv-b,tv-c,tv-d,devices,devices-b,devices-c" "renomeação entre módulos considera origem e destino"   "apps/api/tests/UniOver.IntegrationTests/Tv/Old.cs"   "apps/api/tests/UniOver.IntegrationTests/Devices/Beacons/New.cs"

# Argumentos posicionais, barra invertida e GITHUB_OUTPUT
total=$((total + 1))
: > "$work/output"
GITHUB_OUTPUT="$work/output" bash "$script" $'./apps\\api\\src\\Modules\\Tv\\UniOver.Modules.Tv\\TvModule.cs\r' > /dev/null
if grep -Fxq 'has_parts=true' "$work/output" && grep -Fxq 'parts=tv,tv-b,tv-c,tv-d,agent-protocol,guards' "$work/output"; then
  echo "ok   - argumentos posicionais, barra invertida e gravação em GITHUB_OUTPUT"
else
  echo "FAIL - argumentos posicionais, barra invertida e gravação em GITHUB_OUTPUT: '$(cat "$work/output")'"
  failures=$((failures + 1))
fi

# Padrões quando campos opcionais não estão no JSON
total=$((total + 1))
printf '{"parts":[{"name":"alpha","namespaces":["UniOver.IntegrationTests.Alpha*"]}]}' > "$work/partitions.json"
min_api="$(PARTITIONS_FILE="$work/partitions.json" bash "$script" "apps/api/qualquer.cs")"
min_out="$(PARTITIONS_FILE="$work/partitions.json" bash "$script" "apps/web/qualquer.ts")"
if printf '%s\n' "$min_api" | grep -Fxq 'parts=alpha,rest' && printf '%s\n' "$min_out" | grep -Fxq 'has_parts=false'; then
  echo "ok   - campos opcionais ausentes no JSON usam os padrões"
else
  echo "FAIL - campos opcionais ausentes no JSON usam os padrões"
  failures=$((failures + 1))
fi

# The parts the `api` job runs, each one alone too: no path of the real configuration chooses `guards` by itself.
printf '%s' '{"parts":[{"name":"tv","paths":["apps/api/tv"]},{"name":"agent-protocol","paths":["apps/api/protocol"]},
  {"name":"guards","paths":["apps/api/guards"]}]}' > "$work/partitions.json"
# check_api <has_parts> <api_parts> <parts of the matrix> <label> [paths...]
check_api() {
  local expected actual
  expected="has_parts=$1 api_parts=$2 api_matrix=$(matrix_of "$3")"
  actual="$(printf '%s\n' "${@:5}" | env -u GITHUB_OUTPUT PARTITIONS_FILE="$work/partitions.json" bash "$script" \
    | grep -v '^parts=' | paste -sd ' ')"
  total=$((total + 1))
  if [ "$actual" = "$expected" ]; then
    echo "ok   - $4"
  else
    printf 'FAIL - %s\n       expected: %s\n       got:      %s\n' "$4" "$expected" "$actual"
    failures=$((failures + 1))
  fi
}
check_api false "agent-protocol" "" "agent-protocol alone goes to the api job" "apps/api/protocol"
check_api false "guards" "" "guards alone goes to the api job" "apps/api/guards"
check_api false "agent-protocol,guards" "" "both small parts go to the api job" "apps/api/guards" "apps/api/protocol"
check_api true "agent-protocol,guards" "tv" "both small parts with another part: only the other is in the matrix" \
  "apps/api/guards" "apps/api/protocol" "apps/api/tv"
check_api false "" "" "no part: nothing for the api job nor for the matrix" "apps/web/a.ts"

# Validação de erro em configuração inválida
fails_cfg() {
  local json="$1" label="$2"
  total=$((total + 1))
  printf '%s' "$json" > "$work/partitions.json"
  if PARTITIONS_FILE="$work/partitions.json" bash "$script" </dev/null > /dev/null 2>&1; then
    echo "FAIL - $label: terminou com sucesso"
    failures=$((failures + 1))
  else
    echo "ok   - $label"
  fi
}

fails_cfg '{"parts":[{"name":"rest","namespaces":["X*"]}]}' 'rejeita o nome reservado rest'
fails_cfg '{"parts":[{"name":"tv","namespaces":["X*"]},{"name":"tv","namespaces":["Y*"]}]}' 'rejeita nomes de parte repetidos'

# Namespaces de teste contra a configuração real (check-api-namespaces.sh), com fontes de mentira.
# check_ns <ok|fail> <descrição> <conteúdo do .cs> [trecho esperado na saída]
check_ns() {
  local expected="$1" label="$2" source="$3" excerpt="${4:-}" output actual="ok"
  total=$((total + 1))
  printf '%s\n' "$source" > "$work/Sample.cs"
  output="$(env -u PARTITIONS_FILE bash "$here/check-api-namespaces.sh" "$work" 2>&1)" || actual="fail"
  rm -f "$work/Sample.cs"
  if [ "$actual" = "$expected" ] && [[ "$output" == *"$excerpt"* ]]; then
    echo "ok   - $label"
  else
    echo "FAIL - $label"
    echo "       esperado: $expected $excerpt"
    echo "       obtido:   $actual $output"
    failures=$((failures + 1))
  fi
}

check_ns ok "namespace novo de Devices pertence a uma parte" 'namespace UniOver.IntegrationTests.Devices.Novo;'
check_ns ok "subnamespace de PcControl fica só em pc-control" 'namespace UniOver.IntegrationTests.Devices.PcControl.Novo;'
check_ns ok "namespace declarado para o rest é aceito" 'namespace UniOver.IntegrationTests.Edge;'
check_ns fail "acusa namespace sem partição" 'namespace UniOver.IntegrationTests.Novo;' \
  'UniOver.IntegrationTests.Novo: sem partição'
check_ns fail "acusa namespace em bloco, com BOM" $'\xef\xbb\xbfnamespace UniOver.IntegrationTests.Novo\n{\n}' \
  'UniOver.IntegrationTests.Novo: sem partição'

# Declarações que a leitura por linha não enxerga: comentário não conta, e o que não der para ler reprova.
ok_ns='namespace UniOver.IntegrationTests.Guards;'
unread='declaração de namespace ilegível'
check_ns ok "ignora namespace em comentário de bloco" \
  $'/*\nnamespace UniOver.IntegrationTests.Novo;\n*/\n'"$ok_ns"
check_ns ok "ignora namespace em comentário de bloco com asteriscos" \
  $'/**\n * texto\nnamespace UniOver.IntegrationTests.Novo\n **/\n'"$ok_ns"
check_ns ok "ignora namespace em comentário de linha e de documentação" \
  $'// namespace\n/// <summary>namespace</summary>\n'"$ok_ns"
check_ns ok "ignora namespace em texto comum, literal e bruto" \
  "$ok_ns"$'\nvar a = "namespace x";\nvar b = @"\nnamespace Y ""z""\n";\nvar c = """\nnamespace "W"\n""";\nvar d = $"{x} namespace";'
check_ns ok "ignora o identificador @namespace e nomes que contêm a palavra" \
  "$ok_ns"$'\nvar @namespace = 1;\nvar my_namespace = namespaces;'
check_ns ok "ignora namespace em diretiva e não abre comentário por ela" \
  $'#region namespace /*\n#endregion\n'"$ok_ns"
check_ns ok "aceita comentário entre a palavra, o nome e o fim" \
  'namespace /* a */ UniOver.IntegrationTests.Guards /* b */ ; // c'
check_ns ok "aceita final de linha CRLF" $'namespace UniOver.IntegrationTests.Guards\r\n{\r\n}\r'
check_ns ok "aceita linha em branco e comentário antes da chave" \
  $'namespace UniOver.IntegrationTests.Guards // a\n\n/* b\n*/\n{\n}'
# Marcas de comentário dentro de texto não podem esconder a declaração que vem depois.
hidden=$'\nnamespace UniOver.IntegrationTests.Novo\n{\n}\n// */'
seen='UniOver.IntegrationTests.Novo: sem partição'
check_ns fail "/* em texto comum não abre comentário" 'var a = "\" /*";'"$hidden" "$seen"
check_ns fail "/* em texto literal não abre comentário" 'var a = @"c:\"" /*";'"$hidden" "$seen"
check_ns fail "/* em texto bruto não abre comentário" $'var a = """\n  "" /*\n  """;'"$hidden" "$seen"
check_ns fail "/* em caractere e comentário de linha não abre comentário" \
  $'var a = \'"\'; var b = "/*"; // /*'"$hidden" "$seen"
check_ns fail "texto dentro de interpolação não abre comentário" \
  'var a = $"{{ {(b ? "}" : "/*")} {c:\"} /*";'"$hidden" "$seen"
check_ns fail "interpolação em texto literal e bruto não abre comentário" \
  $'var a = $@"{b["\\""]} /*";\nvar c = $$"""\n  { {{d["}}"]}} " /*\n  """;'"$hidden" "$seen"
check_ns fail "retorno de carro sozinho encerra o comentário de linha" \
  $'// a\rnamespace UniOver.IntegrationTests.Novo;' "$seen"

check_ns fail "acusa comentário que atravessa o fim de um #if" \
  "$ok_ns"$'\n#if NUNCA\n/*\n#endif\nnamespace UniOver.IntegrationTests.Novo { }\n// */' "Sample.cs:4: "
check_ns ok "aceita diretivas dentro de comentário fora de #if" $'/*\n#if X\n#endif\n*/\n'"$ok_ns"
check_ns fail "acusa texto que atravessa o fim de um #if" \
  "$ok_ns"$'\n#if NUNCA\nvar a = @"\n#endif\nnamespace UniOver.IntegrationTests.Novo { }\n// "' "Sample.cs:4: "
check_ns fail "acusa comentário que atravessa o #else" \
  "$ok_ns"$'\n#if NUNCA\n/*\n#else\nnamespace UniOver.IntegrationTests.Novo { }\n// */\n#endif' "Sample.cs:4: "
check_ns fail "acusa comentário que esconde um #if dentro de outro" \
  "$ok_ns"$'\n#if A\n/*\n#if B\n*/\n#endif\n#endif' "Sample.cs:4: "
check_ns ok "aceita comentário depois de #if já fechado" $'#if X\n#endif\n/*\n#else\n*/\n'"$ok_ns"
check_ns fail "acusa nome na linha seguinte" $'namespace\n    UniOver.IntegrationTests.Novo;' "Sample.cs:1: $unread"
check_ns fail "acusa nome quebrado antes do ponto" \
  $'namespace UniOver.IntegrationTests.Guards\n    .Novo;' "Sample.cs:1: $unread"
check_ns fail "acusa nome quebrado depois do ponto" \
  $'namespace UniOver.IntegrationTests.Guards.\n    Novo;' "$unread"
check_ns fail "acusa espaço no meio do nome" 'namespace UniOver.IntegrationTests.Guards . Novo;' "$unread"
check_ns fail "acusa comentário no meio do nome" 'namespace UniOver.IntegrationTests.Guards/* a */.Novo;' "$unread"
check_ns fail "acusa nome com acento" 'namespace UniOver.IntegrationTests.Guardsção;' "$unread"
check_ns fail "acusa nome com @" 'namespace UniOver.IntegrationTests.@Novo;' "$unread"
check_ns fail "acusa declaração depois de outro código na linha" \
  "$ok_ns"$'\nusing System; namespace UniOver.IntegrationTests.Novo { }' "Sample.cs:2: $unread"
check_ns fail "acusa declaração depois de comentário de bloco na linha" \
  $'/*\n*/ using System; namespace UniOver.IntegrationTests.Novo;\n'"$ok_ns" "Sample.cs:2: $unread"
check_ns fail "acusa comentário de bloco sem fim" "$ok_ns"$'\n/* a' "Sample.cs:2: "
check_ns fail "acusa texto sem fim" "$ok_ns"$'\nvar a = "b;' "Sample.cs:2: "
check_ns fail "acusa arquivo em UTF-16" $'\xff\xfen' "UTF-16"

echo "$((total - failures))/$total casos passaram."
[ "$failures" -eq 0 ]
