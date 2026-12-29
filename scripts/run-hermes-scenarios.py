#!/usr/bin/env python3
import argparse,hashlib,json,os,pathlib,shutil,subprocess,sys,tempfile,types,yaml
EXPECTED="d8778557d325ba4ad5c7da02ec9717c7e7b72e66"
def names(definitions):
    values=[]
    for item in definitions:
        full=item["function"]["name"];parts=full.split("__",2)
        if len(parts)!=3 or parts[0]!="mcp":raise AssertionError(f"UNEXPECTED_REGISTRY_NAME:{full}")
        values.append(parts[2])
    return sorted(values)
def payload(value):
    outer=json.loads(value) if isinstance(value,str) else value
    if isinstance(outer,dict) and "error" in outer:return outer
    if not isinstance(outer,dict) or set(outer)!={"result","structuredContent"}:raise AssertionError(f"MCP_ENVELOPE:{outer!r}")
    text=outer["result"]
    if not isinstance(text,str):raise AssertionError("MCP_RESULT_NOT_TEXT")
    if outer["structuredContent"]!={"result":text}:raise AssertionError(f"MCP_STRUCTURED_CONTENT:{outer['structuredContent']!r}")
    try:return json.loads(text)
    except json.JSONDecodeError:raise AssertionError("MCP_RESULT_NOT_JSON")
def main():
    p=argparse.ArgumentParser();p.add_argument("--hermes-source",required=True);p.add_argument("--output",required=True);a=p.parse_args()
    source=pathlib.Path(a.hermes_source).resolve(strict=True);commit=subprocess.check_output(["git","rev-parse","HEAD"],cwd=source,text=True).strip();tag=subprocess.check_output(["git","describe","--tags","--exact-match"],cwd=source,text=True).strip();status=subprocess.check_output(["git","status","--porcelain","--untracked-files=all"],cwd=source,text=True)
    if(commit,tag,status)!=(EXPECTED,"v1.1.2",""):raise SystemExit("HERMES_SOURCE_IDENTITY_OR_CLEANLINESS_MISMATCH")
    for key in list(os.environ):
        if key.endswith('_API_KEY') or key.endswith('_TOKEN') or key.startswith('LIFE_PLANNER_MCP_'):os.environ.pop(key)
    os.environ.update({"LIFE_PLANNER_MCP_URL":"https://planner.invalid/mcp","LIFE_PLANNER_MCP_TOKEN":"fixture-token-not-a-secret","LIFE_PLANNER_OWNER_TIMEZONE":"Europe/Moscow","HERMES_TIMEZONE":"Europe/Moscow"})
    repo=pathlib.Path(__file__).resolve().parent.parent;scenario_doc=yaml.safe_load((repo/"integrations/hermes/tests/scenarios.yaml").read_text());cron=yaml.safe_load((repo/"integrations/hermes/cron/daily-review.example.yaml").read_text())
    with tempfile.TemporaryDirectory(prefix="hermes-life-planner-") as td:
        root=pathlib.Path(td);sys.path.insert(0,str(source))
        from hermes_cli.config import load_config
        from hermes_cli.tools_config import _get_platform_tools
        from tools.mcp_tool import register_mcp_servers,shutdown_mcp_servers
        from tools.registry import registry
        from model_tools import get_tool_definitions
        from cron.jobs import create_job,get_job
        from cron.scheduler import _build_job_prompt,_resolve_cron_enabled_toolsets
        from acp_adapter.session import SessionManager
        from tools.skills_tool import skill_view,reset_skill_view_dedup
        def committed_profile(name):
            profile=root/name;profile.mkdir();shutil.copy2(repo/f"integrations/hermes/config/{name}.example.yaml",profile/"config.yaml");os.environ["HERMES_HOME"]=str(profile);return load_config(),profile
        base_loaded,_=committed_profile("life-planner");interactive_loaded,_=committed_profile("life-planner-interactive");task_forming_loaded,_=committed_profile("life-planner-task-forming")
        assert base_loaded["timezone"]=="Europe/Moscow" and os.environ["HERMES_TIMEZONE"]==base_loaded["timezone"] and base_loaded["mcp_servers"]["life_planner_read"]["url"]=="https://planner.invalid/mcp"
        assert base_loaded["mcp_servers"]["life_planner_read"]["headers"]=={"Authorization":"Bearer fixture-token-not-a-secret"}
        assert interactive_loaded["platform_toolsets"]["cli"]==["life_planner_interactive"] and task_forming_loaded["platform_toolsets"]["cli"]==["no_mcp"]
        home=root/"runtime";home.mkdir();log=home/"calls.jsonl";raw=yaml.safe_load((repo/"integrations/hermes/config/life-planner-interactive.example.yaml").read_text())
        for cfg in raw["mcp_servers"].values():
            cfg.pop("url");cfg.pop("headers");cfg.update({"command":sys.executable,"args":[str(repo/"scripts/hermes-life-planner-mcp-fixture.py")],"env":{"LIFE_PLANNER_SCENARIO_LOG":str(log)}})
        (home/"config.yaml").write_text(yaml.safe_dump(raw,sort_keys=True));skill_source=repo/"integrations/hermes/life-planner/SKILL.md";skill_target=home/"skills/life-planner/SKILL.md";skill_target.parent.mkdir(parents=True);shutil.copy2(skill_source,skill_target);skill_bytes=skill_source.read_bytes();skill_sha=hashlib.sha256(skill_bytes).hexdigest();os.environ["HERMES_HOME"]=str(home)
        loaded=load_config();registered=register_mcp_servers(loaded["mcp_servers"]);assert registered
        read_alias="life_planner_read";interactive_alias="life_planner_interactive"
        aliases=registry.get_registered_toolset_aliases();assert aliases[read_alias]=="mcp-life_planner_read" and aliases[interactive_alias]=="mcp-life_planner_interactive"
        assert [name.split("__",2)[2] for name in registry.get_tool_names_for_toolset(aliases[read_alias])]==["get_planner_context"]
        assert sorted(name.split("__",2)[2] for name in registry.get_tool_names_for_toolset(aliases[interactive_alias]))==["apply_planner_changes","get_planner_context","preview_planner_changes"]
        interactive_toolsets=sorted(_get_platform_tools(loaded,"cli"));task_forming_toolsets=sorted(_get_platform_tools(task_forming_loaded,"cli"));assert interactive_toolsets==[interactive_alias]
        assert task_forming_toolsets==[]
        job=create_job(prompt=cron["prompt"],schedule=cron["schedule"],name=cron["name"],skills=cron["skills"],enabled_toolsets=cron["enabled_toolsets"]);stored=get_job(job["id"]);assert stored and stored["skills"]==["life-planner"] and stored["enabled_toolsets"]==[read_alias] and stored["schedule_display"]=="30 7 * * *"
        resolved=_resolve_cron_enabled_toolsets(stored,loaded);assert resolved==[read_alias],resolved
        effective_cron_prompt=_build_job_prompt(stored);assert skill_bytes.decode().strip() in effective_cron_prompt and cron["prompt"] in effective_cron_prompt
        transcripts=[]
        for scenario in scenario_doc["scenarios"]:
            mode=scenario["mode"];toolsets=task_forming_toolsets if mode=="task-forming" else (resolved if mode=="cron" else [read_alias] if mode=="read" else interactive_toolsets)
            definitions=get_tool_definitions(enabled_toolsets=toolsets,quiet_mode=True,skip_tool_search_assembly=True);surface=names(definitions);assert surface==sorted(scenario["expected_tools"])
            assert not set(surface).intersection(scenario.get("forbidden_tools",[])),(scenario["name"],surface)
            agent=types.SimpleNamespace(model="scenario",enabled_toolsets=toolsets,tools=definitions,valid_tool_names={item["function"]["name"] for item in definitions},system_prompt="",loaded_skills=[]);manager=SessionManager(agent_factory=lambda:agent);session=manager.create_session(cwd=str(repo));reset_skill_view_dedup(session.session_id);loaded_skill=json.loads(skill_view("life-planner",task_id=session.session_id,preprocess=False));assert loaded_skill["success"] is True and loaded_skill["name"]=="life-planner" and loaded_skill["content"].encode()==skill_bytes;agent.system_prompt=effective_cron_prompt if mode=="cron" else loaded_skill["content"];agent.loaded_skills=["life-planner"]
            calls=[];semantic=[]
            for step in scenario.get("calls",[]):
                full=next(item["function"]["name"] for item in definitions if item["function"]["name"].endswith("_"+step["tool"]));result=payload(registry.dispatch(full,step["input"]));assert result==step["expect"],(scenario["name"],step,result);calls.append(step["tool"]);semantic.append(result)
            if scenario["name"].startswith("review-"):assert calls==["get_planner_context"]
            for forbidden in scenario.get("forbidden_calls",[]):assert forbidden not in calls
            if scenario.get("forbidden_calls_after_conflict"):
                conflict_index=next(index for index,value in enumerate(semantic) if value.get("code")=="CONTEXT_CHANGED")
                assert not set(calls[conflict_index+1:]).intersection(scenario["forbidden_calls_after_conflict"])
            unknown=payload(registry.dispatch("mcp__life_planner_read__unknown",{}));assert "error" in unknown
            transcripts.append({"scenario":scenario["name"],"session_id":session.session_id,"mode":mode,"harness_kind":"real-hermes-config-cron-skill-registry-session-with-deterministic-local-mcp-fixture-no-llm","skill_loaded_via":"cron.scheduler._build_job_prompt" if mode=="cron" else "tools.skills_tool.skill_view","skill_sha256":skill_sha,"tool_surface":surface,"calls":calls,"semantic_results":semantic,"unknown_call_denied":True});manager.cleanup()
        if len({row["session_id"] for row in transcripts})!=len(transcripts):raise AssertionError("SESSION_REUSE")
        import importlib.metadata as metadata
        distribution_version=metadata.version("hermes-agent");mcp_version=metadata.version("mcp");assert (distribution_version,mcp_version)==("0.21.0","2.0.0")
        pathlib.Path(a.output).write_text(json.dumps({"hermes_commit":commit,"hermes_tag":tag,"distribution_version":distribution_version,"mcp_version":mcp_version,"source_clean":True,"timezone":loaded["timezone"],"cron_job":{"skills":stored["skills"],"enabled_toolsets":stored["enabled_toolsets"],"schedule":stored["schedule_display"]},"transcripts":transcripts},indent=2,sort_keys=True)+"\n");shutdown_mcp_servers()
if __name__=="__main__":main()
