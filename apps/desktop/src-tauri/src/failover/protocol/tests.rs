use super::*;
use std::io::{self, Read};

fn prepared(api: UpstreamApi, body: Value) -> PreparedRequest {
    prepare(api, &serde_json::to_vec(&body).unwrap(), false).unwrap()
}
fn request(api: UpstreamApi, body: Value) -> Value {
    serde_json::from_slice(&prepared(api, body).bytes).unwrap()
}
fn events(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

struct ByteReader(Vec<u8>, usize);
impl Read for ByteReader {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if self.1 == self.0.len() {
            return Ok(0);
        }
        output[0] = self.0[self.1];
        self.1 += 1;
        Ok(1)
    }
}
fn streamed(api: UpstreamApi, input: &str, context: ToolContext) -> String {
    let mut reader = ResponseStream::new(
        ByteReader(input.as_bytes().to_vec(), 0),
        api,
        context,
        "fixture".into(),
    );
    let mut text = String::new();
    reader.read_to_string(&mut text).unwrap();
    text
}

#[test]
fn from_provider_accepts_every_alias_from_either_side() {
    // The frontend mirror of this table lives in providerProtocol.ts; both
    // sides must canonicalize the same names so the editor, routing and
    // connection tests agree on whether conversion is required.
    let groups: [(UpstreamApi, &[&str]); 4] = [
        (UpstreamApi::Responses, &["responses", "openai_responses"]),
        (
            UpstreamApi::ChatCompletions,
            &[
                "chat",
                "chat_completions",
                "openai_chat",
                "chat-completions",
            ],
        ),
        (
            UpstreamApi::AnthropicMessages,
            &[
                "anthropic",
                "anthropic_messages",
                "anthropic-messages",
                "messages",
                "claude",
            ],
        ),
        (
            UpstreamApi::Gemini,
            &["gemini", "gemini_native", "generate_content"],
        ),
    ];
    for (expected, names) in groups {
        for name in names {
            let padded_upper = format!(" \t{}\n", name.to_ascii_uppercase());
            for (value, legacy) in [
                (Some(*name), "responses"),
                (None, *name),
                (Some("  "), *name),
                (Some(padded_upper.as_str()), "responses"),
                (None, padded_upper.as_str()),
            ] {
                let parsed = UpstreamApi::from_provider(value, legacy).unwrap();
                assert_eq!(parsed, expected, "{value:?} / {legacy:?}");
                assert_eq!(
                    parsed.requires_routing(),
                    expected != UpstreamApi::Responses,
                    "{value:?} / {legacy:?}"
                );
            }
            // A name from another group on the legacy side never merges
            // into this protocol: the explicit choice decides.
            for (other, other_names) in groups {
                if other == expected {
                    continue;
                }
                for other_name in other_names {
                    assert_eq!(
                        UpstreamApi::from_provider(Some(name), other_name).unwrap(),
                        expected,
                        "{name} / {other_name}"
                    );
                }
            }
        }
    }
    for unknown in [
        "unknown_native",
        "Unknown_Native",
        "responses2",
        "chat_completion",
        "message",
        "gemini-native",
        "official",
    ] {
        assert!(
            UpstreamApi::from_provider(Some(unknown), "responses").is_err(),
            "{unknown:?} must not read as a known protocol"
        );
        assert!(
            UpstreamApi::from_provider(None, unknown).is_err(),
            "legacy {unknown:?} must not read as a known protocol"
        );
    }
}

#[test]
fn request_conversions_preserve_roles_media_tools_and_parallel_results() {
    let body = json!({"model":"fixture","instructions":"system instruction","max_output_tokens":7000,"client_metadata":{"session_id":"fixture-session","client_version":"fixture"},"input":[
        {"role":"developer","content":"developer instruction"},
        {"role":"user","content":[{"type":"input_text","text":"inspect this"},{"type":"input_image","image_url":"data:image/png;base64,aGVsbG8="}]},
        {"type":"function_call","call_id":"call-1","namespace":"functions","name":"read","arguments":"{\"path\":\"x\"}"},
        {"type":"custom_tool_call","call_id":"call-2","name":"apply_patch","input":"*** Begin Patch\n*** End Patch"},
        {"type":"function_call_output","call_id":"call-1","output":"file text"},
        {"type":"custom_tool_call_output","call_id":"call-2","output":[{"type":"input_text","text":"patched"},{"type":"input_image","image_url":"data:image/png;base64,aGVsbG8="}]}
    ],"tools":[{"type":"namespace","name":"functions","tools":[{"type":"function","name":"read","parameters":{"type":"object","properties":{"path":{"type":"string"}}}}]},{"type":"custom","name":"apply_patch","description":"Apply a patch","format":{"type":"grammar","syntax":"lark","definition":"start: /.+/"}}]});
    let native_bytes = serde_json::to_vec(&body).unwrap();
    assert_eq!(
        prepare(UpstreamApi::Responses, &native_bytes, false)
            .unwrap()
            .bytes,
        native_bytes
    );
    let chat = request(UpstreamApi::ChatCompletions, body.clone());
    assert!(chat.get("client_metadata").is_none());
    assert_eq!(chat["messages"][0]["role"], "system");
    assert_eq!(chat["messages"][1]["role"], "system");
    assert_eq!(
        chat["messages"][2]["content"][1]["image_url"]["url"],
        "data:image/png;base64,aGVsbG8="
    );
    assert_eq!(
        chat["messages"][3]["tool_calls"].as_array().unwrap().len(),
        2
    );
    assert_eq!(chat["messages"][4]["tool_call_id"], "call-1");
    assert_eq!(chat["messages"][5]["tool_call_id"], "call-2");
    assert_eq!(chat["messages"][6]["role"], "user");
    assert!(chat["tools"][0]["function"]["name"]
        .as_str()
        .unwrap()
        .starts_with("functions__read_"));
    assert!(chat["tools"][1]["function"]["description"]
        .as_str()
        .unwrap()
        .contains("grammar"));
    let anthropic = request(UpstreamApi::AnthropicMessages, body.clone());
    assert!(anthropic.get("client_metadata").is_none());
    assert!(anthropic["system"]
        .as_str()
        .unwrap()
        .contains("developer instruction"));
    assert_eq!(anthropic["max_tokens"], 7000);
    assert_eq!(
        anthropic["messages"][0]["content"][1]["source"]["media_type"],
        "image/png"
    );
    assert_eq!(
        anthropic["messages"][1]["content"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        anthropic["messages"][2]["content"][1]["content"][1]["type"],
        "image"
    );
    let gemini = request(UpstreamApi::Gemini, body);
    assert!(gemini.get("client_metadata").is_none());
    assert_eq!(
        gemini["systemInstruction"]["parts"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        gemini["contents"][0]["parts"][1]["inlineData"]["mimeType"],
        "image/png"
    );
    assert_eq!(
        gemini["contents"][1]["parts"][0]["functionCall"]["id"],
        "call-1"
    );
    assert_eq!(
        gemini["contents"][2]["parts"][0]["functionResponse"]["id"],
        "call-1"
    );
    assert_eq!(
        gemini["contents"][2]["parts"][0]["functionResponse"]["name"],
        gemini["contents"][1]["parts"][0]["functionCall"]["name"]
    );
}

#[test]
fn unsupported_responses_server_state_is_explicit_and_native_bytes_are_unchanged() {
    for api in [
        UpstreamApi::ChatCompletions,
        UpstreamApi::AnthropicMessages,
        UpstreamApi::Gemini,
    ] {
        for body in [
            json!({"model":"fixture","input":"x","previous_response_id":"resp-remote"}),
            json!({"model":"fixture","input":[{"type":"reasoning","encrypted_content":"opaque-upstream-ciphertext"}]}),
            json!({"model":"fixture","input":[{"type":"item_reference","id":"remote-item"}]}),
        ] {
            let bytes = serde_json::to_vec(&body).unwrap();
            assert!(prepare(api, &bytes, false).is_err());
            assert_eq!(
                prepare(UpstreamApi::Responses, &bytes, false)
                    .unwrap()
                    .bytes,
                bytes
            );
        }
        assert!(prepare(api, br#"{"model":"fixture","input":"x"}"#, true)
            .unwrap_err()
            .contains("compact"));
    }
}

#[test]
fn namespace_and_custom_tools_restore_original_codex_shapes() {
    let prepared = prepared(
        UpstreamApi::ChatCompletions,
        json!({"model":"fixture","input":"x","tools":[{"type":"namespace","name":"functions","tools":[{"type":"function","name":"read"}]},{"type":"custom","name":"apply_patch"}]}),
    );
    let name = prepared.context.upstream_name("read", Some("functions"));
    let body = json!({"id":"chat-1","choices":[{"finish_reason":"tool_calls","message":{"tool_calls":[{"id":"a","function":{"name":name,"arguments":"{}"}},{"id":"b","function":{"name":"apply_patch","arguments":"{\"input\":\"patch text\"}"}}]}}],"usage":{"prompt_tokens":3,"completion_tokens":4}});
    let converted = convert_response(
        UpstreamApi::ChatCompletions,
        &body,
        &prepared.context,
        "fixture",
    )
    .unwrap();
    assert_eq!(converted["output"][0]["namespace"], "functions");
    assert_eq!(converted["output"][0]["name"], "read");
    assert_eq!(converted["output"][1]["type"], "custom_tool_call");
    assert_eq!(converted["output"][1]["input"], "patch text");
    assert_eq!(converted["usage"]["total_tokens"], 7);
}

#[test]
fn float_token_counts_are_not_read_as_zero() {
    // Some relays report usage counts as JSON floats; they are not zero.
    let prepared = prepared(
        UpstreamApi::ChatCompletions,
        json!({"model":"fixture","input":"x"}),
    );
    let body = json!({"id":"chat-2","choices":[{"finish_reason":"stop","message":{"content":"ok"}}],"usage":{"prompt_tokens":1200.0,"completion_tokens":34.9,"prompt_tokens_details":{"cached_tokens":100.0}}});
    let converted = convert_response(
        UpstreamApi::ChatCompletions,
        &body,
        &prepared.context,
        "fixture",
    )
    .unwrap();
    assert_eq!(converted["usage"]["input_tokens"], 1200);
    assert_eq!(converted["usage"]["output_tokens"], 34);
    assert_eq!(converted["usage"]["total_tokens"], 1234);
    assert_eq!(
        converted["usage"]["input_tokens_details"]["cached_tokens"],
        100
    );
}

#[test]
fn chat_sse_crosses_utf8_crlf_and_fragmented_function_json() {
    let context = prepared(
        UpstreamApi::ChatCompletions,
        json!({"model":"fixture","input":"x","tools":[{"type":"function","name":"read"}]}),
    )
    .context;
    let input=concat!("data: {\"id\":\"c\",\"choices\":[{\"delta\":{\"content\":\"中文🙂\"}}]}\r\n\r\n", "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call-x\",\"function\":{\"name\":\"read\",\"arguments\":\"{\\\"x\\\":\"}}]}}]}\r\n\r\n", "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"1}\"}}]},\"finish_reason\":\"tool_calls\"}]}\r\n\r\n", "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":2}}\r\n\r\n", "data: [DONE]\r\n\r\n");
    let output = streamed(UpstreamApi::ChatCompletions, input, context);
    let events = events(&output);
    assert!(events
        .iter()
        .any(|v| v["type"] == "response.output_text.delta" && v["delta"] == "中文🙂"));
    let response = &events.last().unwrap()["response"];
    assert_eq!(response["status"], "completed");
    assert_eq!(response["output"][1]["call_id"], "call-x");
    assert_eq!(response["output"][1]["arguments"], "{\"x\":1}");
    assert_eq!(response["usage"]["total_tokens"], 7);
}

#[test]
fn stream_error_before_output_returns_error_and_after_output_emits_failed() {
    let error = "event: error\ndata: {\"error\":{\"message\":\"fixture outage\"}}\n\n";
    let mut early = ResponseStream::new(
        io::Cursor::new(error),
        UpstreamApi::ChatCompletions,
        ToolContext::default(),
        "fixture".into(),
    );
    let mut bytes = Vec::new();
    assert!(early.read_to_end(&mut bytes).is_err());
    assert!(bytes.is_empty());
    let output = streamed(
        UpstreamApi::ChatCompletions,
        &format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"partial\"}}}}]}}\n\n{error}"),
        ToolContext::default(),
    );
    let events = events(&output);
    assert_eq!(events.last().unwrap()["type"], "response.failed");
    assert!(events.iter().all(|v| v["type"] != "response.completed"));
}

#[test]
fn stream_eof_without_terminal_signal_is_incomplete() {
    for (api, input) in [
        (
            UpstreamApi::ChatCompletions,
            "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n",
        ),
        (
            UpstreamApi::Gemini,
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"partial\"}]}}]}\n\n",
        ),
    ] {
        let output = streamed(api, input, ToolContext::default());
        let events = events(&output);
        assert_eq!(events.last().unwrap()["type"], "response.incomplete");
        assert_eq!(
            events.last().unwrap()["response"]["incomplete_details"]["reason"],
            "stream_truncated"
        );
    }
}

#[test]
fn anthropic_thinking_signature_and_gemini_tool_signature_round_trip() {
    let ctx = prepared(
        UpstreamApi::Gemini,
        json!({"model":"fixture","input":"x","tools":[{"type":"function","name":"read"}]}),
    )
    .context;
    let anthropic = json!({"id":"m","type":"message","content":[{"type":"thinking","thinking":"analysis","signature":"signed-thinking"},{"type":"tool_use","id":"call-a","name":"read","input":{}}],"stop_reason":"tool_use","usage":{"input_tokens":2,"output_tokens":3,"cache_read_input_tokens":5}});
    let response =
        convert_response(UpstreamApi::AnthropicMessages, &anthropic, &ctx, "fixture").unwrap();
    assert_eq!(response["usage"]["input_tokens"], 7);
    let mut history = vec![json!({"role":"user","content":"inspect"})];
    history.extend(response["output"].as_array().unwrap().clone());
    history.push(json!({"type":"function_call_output","call_id":"call-a","output":"done"}));
    let anthropic_req = request(
        UpstreamApi::AnthropicMessages,
        json!({"model":"fixture","input":history}),
    );
    assert_eq!(
        anthropic_req["messages"][1]["content"][0]["signature"],
        "signed-thinking"
    );
    let gemini = json!({"responseId":"g","candidates":[{"content":{"parts":[{"functionCall":{"name":"read","args":{}},"thoughtSignature":"signed-function"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":2,"candidatesTokenCount":3,"thoughtsTokenCount":4}});
    let response = convert_response(UpstreamApi::Gemini, &gemini, &ctx, "fixture").unwrap();
    let call = response["output"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["type"] == "function_call")
        .unwrap();
    let mut history = vec![json!({"role":"user","content":"inspect"})];
    history.extend(response["output"].as_array().unwrap().clone());
    history.push(json!({"type":"function_call_output","call_id":call["call_id"],"output":"done"}));
    let request = request(
        UpstreamApi::Gemini,
        json!({"model":"fixture","input":history}),
    );
    assert_eq!(request["contents"][1]["parts"].as_array().unwrap().len(), 1);
    assert_eq!(
        request["contents"][1]["parts"][0]["thoughtSignature"],
        "signed-function"
    );
    assert_eq!(response["usage"]["output_tokens"], 7);
}

#[test]
fn stream_json_fallback_and_length_reason_are_truthful() {
    let input = r#"{"id":"chat","choices":[{"message":{"content":"truncated"},"finish_reason":"length"}],"usage":{"prompt_tokens":2,"completion_tokens":3}}"#;
    let output = streamed(UpstreamApi::ChatCompletions, input, ToolContext::default());
    let events = events(&output);
    assert_eq!(events.last().unwrap()["type"], "response.incomplete");
    assert_eq!(
        events.last().unwrap()["response"]["incomplete_details"]["reason"],
        "max_output_tokens"
    );
}

#[test]
fn gemini_signed_text_chunks_replay_on_the_matching_assistant_message() {
    let input="data: {\"responseId\":\"g\",\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"hello \"}]}}]}\n\ndata: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"world\",\"thoughtSignature\":\"signature\"}]},\"finishReason\":\"STOP\"}]}\n\n";
    let output = streamed(UpstreamApi::Gemini, input, ToolContext::default());
    let ev = events(&output);
    let response = &ev.last().unwrap()["response"];
    let mut history = vec![json!({"role":"user","content":"hello world"})];
    history.extend(response["output"].as_array().unwrap().clone());
    history.push(json!({"role":"user","content":"continue"}));
    let converted = request(
        UpstreamApi::Gemini,
        json!({"model":"gemini-2.5-pro","input":history}),
    );
    assert!(converted["contents"][0]["parts"][0]
        .get("thoughtSignature")
        .is_none());
    assert_eq!(converted["contents"][1]["parts"][0]["text"], "hello world");
    assert_eq!(
        converted["contents"][1]["parts"][0]["thoughtSignature"],
        "signature"
    );
    let mut history = vec![json!({"role":"user","content":"OK"})];
    for (id, sig) in [("g1", "sig1"), ("g2", "sig2")] {
        let converted=convert_response(UpstreamApi::Gemini,&json!({"responseId":id,"candidates":[{"content":{"parts":[{"text":"OK","thoughtSignature":sig}]},"finishReason":"STOP"}]}),&ToolContext::default(),"fixture").unwrap();
        history.extend(converted["output"].as_array().unwrap().clone());
        history.push(json!({"role":"user","content":"OK"}));
    }
    let converted = request(
        UpstreamApi::Gemini,
        json!({"model":"fixture","input":history}),
    );
    assert_eq!(
        converted["contents"][1]["parts"][0]["thoughtSignature"],
        "sig1"
    );
    assert_eq!(
        converted["contents"][3]["parts"][0]["thoughtSignature"],
        "sig2"
    );
}

#[test]
fn gemini_single_tool_constraint_buffers_tools_and_rejects_parallel_execution() {
    let prepared = prepared(
        UpstreamApi::Gemini,
        json!({"model":"gemini-2.5-pro","input":"x","parallel_tool_calls":false,"tools":[{"type":"function","name":"read"}]}),
    );
    let request: Value = serde_json::from_slice(&prepared.bytes).unwrap();
    assert!(request["systemInstruction"]["parts"][0]["text"]
        .as_str()
        .unwrap()
        .contains("at most one"));
    let response = json!({"candidates":[{"content":{"parts":[{"functionCall":{"name":"read","args":{}}},{"functionCall":{"name":"read","args":{}}}]},"finishReason":"STOP"}]});
    assert!(
        convert_response(UpstreamApi::Gemini, &response, &prepared.context, "fixture").is_err()
    );
    let input = format!("data: {response}\n\n");
    let mut stream = ResponseStream::new(
        ByteReader(input.into_bytes(), 0),
        UpstreamApi::Gemini,
        prepared.context.clone(),
        "fixture".into(),
    );
    let mut bytes = Vec::new();
    assert!(stream.read_to_end(&mut bytes).is_err());
    assert!(bytes.is_empty());
    let input=format!("data: {{\"candidates\":[{{\"content\":{{\"parts\":[{{\"text\":\"planning\"}}]}}}}]}}\n\ndata: {response}\n\n");
    let output = streamed(UpstreamApi::Gemini, &input, prepared.context.clone());
    let ev = events(&output);
    assert_eq!(ev.last().unwrap()["type"], "response.failed");
    assert!(ev
        .iter()
        .all(|v| v["type"] != "response.output_item.done" || v["item"]["type"] != "function_call"));
    let single="data: {\"candidates\":[{\"content\":{\"parts\":[{\"functionCall\":{\"name\":\"read\",\"args\":{}}}]},\"finishReason\":\"STOP\"}]}\n\n";
    let output = streamed(UpstreamApi::Gemini, single, prepared.context);
    assert_eq!(
        events(&output).last().unwrap()["type"],
        "response.completed"
    );
}

#[test]
fn chat_parallel_results_keep_media_after_all_tool_responses_and_reasoning_on_call() {
    let body = json!({"model":"fixture","input":[{"role":"user","content":"x"},{"type":"reasoning","summary":[{"text":"analysis"}]},{"role":"assistant","content":"Let me check"},{"type":"function_call","call_id":"a","name":"read","arguments":"{}"},{"type":"function_call","call_id":"b","name":"read","arguments":"{}"},{"type":"function_call_output","call_id":"a","output":[{"type":"input_image","image_url":"data:image/png;base64,aGVsbG8="}]},{"type":"function_call_output","call_id":"b","output":"done"}]});
    let converted = request(UpstreamApi::ChatCompletions, body);
    let messages = converted["messages"].as_array().unwrap();
    assert_eq!(messages[1]["reasoning_content"], "analysis");
    assert_eq!(messages[1]["content"][0]["text"], "Let me check");
    assert_eq!(messages[1]["tool_calls"].as_array().unwrap().len(), 2);
    assert_eq!(messages[2]["tool_call_id"], "a");
    assert_eq!(messages[3]["tool_call_id"], "b");
    assert_eq!(messages[4]["role"], "user");
}

#[test]
fn structured_output_and_unsupported_parameters_are_explicit() {
    let body = json!({"model":"fixture","input":"x","text":{"format":{"type":"json_schema","name":"test","strict":true,"schema":{"type":"object","properties":{"ok":{"type":"boolean"}}}}}});
    let chat = request(UpstreamApi::ChatCompletions, body.clone());
    assert_eq!(chat["response_format"]["json_schema"]["strict"], true);
    let anth = request(UpstreamApi::AnthropicMessages, body.clone());
    assert_eq!(anth["output_config"]["format"]["schema"]["type"], "object");
    let gem = request(UpstreamApi::Gemini, body);
    assert_eq!(
        gem["generationConfig"]["responseMimeType"],
        "application/json"
    );
    assert_eq!(
        gem["generationConfig"]["responseJsonSchema"]["type"],
        "object"
    );
    for body in [
        json!({"model":"fixture","input":"x","unknown_setting":1}),
        json!({"model":"fixture","input":"x","tools":{}}),
        json!({"model":"fixture","input":"x","tool_choice":"required"}),
        json!({"model":"fixture","input":"x","tools":[{"type":"function","name":"read"},{"type":"function","name":"read"}]}),
    ] {
        assert!(prepare(
            UpstreamApi::ChatCompletions,
            &serde_json::to_vec(&body).unwrap(),
            false
        )
        .is_err());
    }
    assert!(prepare(
        UpstreamApi::AnthropicMessages,
        &serde_json::to_vec(
            &json!({"model":"fixture","input":"x","temperature":0.2,"reasoning":{"effort":"high"}})
        )
        .unwrap(),
        false
    )
    .unwrap_err()
    .contains("temperature"));
    let ultra = request(
        UpstreamApi::AnthropicMessages,
        json!({"model":"fixture","input":"x","max_output_tokens":80000,"reasoning":{"effort":"ultra"}}),
    );
    assert_eq!(ultra["thinking"]["budget_tokens"], 32768);
}

#[test]
fn terminal_sse_does_not_consume_late_error_or_transport_reset() {
    struct ResetAfter(Vec<Vec<u8>>, usize);
    impl Read for ResetAfter {
        fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
            if self.1 == self.0.len() {
                return Err(io::Error::new(io::ErrorKind::ConnectionReset, "late reset"));
            }
            let chunk = &self.0[self.1];
            bytes[..chunk.len()].copy_from_slice(chunk);
            self.1 += 1;
            Ok(chunk.len())
        }
    }
    let chunks = vec![
        b"data: {\"choices\":[{\"delta\":{\"content\":\"hello\"}}]}\n\n".to_vec(),
        b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
            .to_vec(),
        b"event: error\ndata: {\"error\":{\"message\":\"late\"}}\n\n".to_vec(),
    ];
    let mut stream = ResponseStream::new(
        ResetAfter(chunks, 0),
        UpstreamApi::ChatCompletions,
        ToolContext::default(),
        "fixture".into(),
    );
    let mut output = String::new();
    stream.read_to_string(&mut output).unwrap();
    let ev = events(&output);
    assert_eq!(
        ev.iter()
            .filter(|v| v["type"] == "response.completed")
            .count(),
        1
    );
    assert!(ev.iter().all(|v| v["type"] != "response.failed"));
}

#[test]
fn json_stream_fallback_has_empty_added_items_before_deltas() {
    let input = r#"{"id":"chat","choices":[{"message":{"content":"hello","tool_calls":[{"id":"a","function":{"name":"read","arguments":"{\"x\":1}"}}]},"finish_reason":"tool_calls"}]}"#;
    let output = streamed(UpstreamApi::ChatCompletions, input, ToolContext::default());
    let ev = events(&output);
    let added = ev
        .iter()
        .filter(|v| v["type"] == "response.output_item.added")
        .collect::<Vec<_>>();
    assert_eq!(added[0]["item"]["status"], "in_progress");
    assert_eq!(added[0]["item"]["content"], json!([]));
    assert_eq!(added[1]["item"]["arguments"], "");
    let part = ev
        .iter()
        .find(|v| v["type"] == "response.content_part.added")
        .unwrap();
    assert_eq!(part["part"]["text"], "");
}

#[test]
fn request_conversion_preserves_call_id_less_context_outputs_and_orders_parallel_results() {
    // Codex 桌面端会注入不带 call_id 的“附加上下文”输出项（goal 目标、内置浏览器状态等）。
    // 这类条目必须降级成文本上下文，而不是让整轮请求以“缺少 call_id”失败；
    // 且当附加上下文穿插在并行工具结果中间时，必须延后到全部工具结果之后再附加，
    // 保证 Chat / Anthropic / Gemini 协议块顺序全部合法。
    let body = json!({"model":"fixture","input":[
        {"role":"user","content":"inspect this"},
        {"type":"function_call","call_id":"call-1","name":"read","arguments":"{}"},
        {"type":"function_call","call_id":"call-2","name":"list","arguments":"{}"},
        {"type":"function_call_output","call_id":"call-1","output":"file text"},
        {"type":"function_call_output","name":"goal_objective","namespace":"agent","output":"reach the goal","metadata":{"additional_context_tool_output":true,"client_authored":false}},
        {"type":"function_call_output","call_id":"call-2","output":"dir text"},
        {"type":"function_call_output","name":"browser_tabs","output":[{"type":"input_text","text":"tab alpha"}]}
    ]});

    let chat = request(UpstreamApi::ChatCompletions, body.clone());
    let messages = chat["messages"].as_array().unwrap();
    assert_eq!(messages[1]["role"], "assistant");
    assert!(messages[1]["content"].is_null());
    assert_eq!(messages[2]["role"], "tool");
    assert_eq!(messages[2]["tool_call_id"], "call-1");
    assert_eq!(messages[3]["role"], "tool");
    assert_eq!(messages[3]["tool_call_id"], "call-2");
    let last = messages.last().unwrap();
    assert_eq!(last["role"], "user");
    let content = last["content"].to_string();
    assert!(content.contains("goal_objective") && content.contains("reach the goal"), "{content}");
    assert!(content.contains("browser_tabs") && content.contains("tab alpha"), "{content}");

    let anthropic = request(UpstreamApi::AnthropicMessages, body.clone());
    let anth_messages = anthropic["messages"].as_array().unwrap();
    let anth_user = anth_messages.last().unwrap();
    assert_eq!(anth_user["role"], "user");
    let blocks = anth_user["content"].as_array().unwrap();
    assert_eq!(blocks[0]["type"], "tool_result");
    assert_eq!(blocks[0]["tool_use_id"], "call-1");
    assert_eq!(blocks[1]["type"], "tool_result");
    assert_eq!(blocks[1]["tool_use_id"], "call-2");
    assert_eq!(blocks[2]["type"], "text");
    assert!(blocks[2]["text"].as_str().unwrap().contains("reach the goal"));
    assert_eq!(blocks[3]["type"], "text");
    assert!(blocks[3]["text"].as_str().unwrap().contains("tab alpha"));

    let gemini = request(UpstreamApi::Gemini, body);
    let gem_parts = gemini["contents"].as_array().unwrap().last().unwrap()["parts"]
        .as_array()
        .unwrap();
    assert!(gem_parts[0].get("functionResponse").is_some());
    assert!(gem_parts[1].get("functionResponse").is_some());
    assert!(gem_parts[2]["text"].as_str().unwrap().contains("reach the goal"));
    assert!(gem_parts[3]["text"].as_str().unwrap().contains("tab alpha"));
}

#[test]
fn request_conversion_rejects_malformed_or_unmarked_missing_call_id() {
    for invalid in [
        json!({"model":"fixture","input":[{"role":"user","content":"x"},{"type":"function_call_output","call_id":"","name":"goal_objective","output":"y","metadata":{"additional_context_tool_output":true}}]}),
        json!({"model":"fixture","input":[{"role":"user","content":"x"},{"type":"function_call_output","call_id":7,"name":"goal_objective","output":"y","metadata":{"additional_context_tool_output":true}}]}),
        json!({"model":"fixture","input":[{"role":"user","content":"x"},{"type":"function_call_output","call_id":{},"name":"goal_objective","output":"y","metadata":{"additional_context_tool_output":true}}]}),
        json!({"model":"fixture","input":[{"role":"user","content":"x"},{"type":"function_call_output","output":"broken tool output without id or marker"}]}),
    ] {
        let bytes = serde_json::to_vec(&invalid).unwrap();
        assert!(
            prepare(UpstreamApi::ChatCompletions, &bytes, false).is_err(),
            "expected invalid call_id payload to fail: {invalid}"
        );
    }
}

#[test]
fn request_conversion_ignores_explicit_null_optional_parameters() {
    let body = json!({
        "model": "fixture",
        "input": "hello",
        "temperature": null,
        "top_p": null,
        "max_output_tokens": null,
        "stop": null,
        "reasoning": {"effort": "high"}
    });
    let chat = request(UpstreamApi::ChatCompletions, body.clone());
    assert!(chat.get("temperature").is_none());
    assert!(chat.get("top_p").is_none());
    assert!(chat.get("max_tokens").is_none());
    assert!(chat.get("stop").is_none());

    let anthropic = request(UpstreamApi::AnthropicMessages, body.clone());
    assert!(anthropic.get("temperature").is_none());
    assert!(anthropic.get("top_p").is_none());
    assert!(anthropic.get("thinking").is_some());

    let gemini = request(UpstreamApi::Gemini, body);
    assert!(gemini["generationConfig"].get("temperature").is_none());
    assert!(gemini["generationConfig"].get("topP").is_none());
    assert!(gemini["generationConfig"].get("maxOutputTokens").is_none());
}

#[test]
fn streaming_tool_call_emits_before_completion_and_gemini_tolerates_signature_only_part() {
    // 1. Chat & Anthropic tool calls must release initial SSE frames as soon as
    // tool progress arrives, instead of withholding bytes until [DONE] / block_stop.
    let chat_partial = "data: {\"id\":\"c1\",\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call-1\",\"function\":{\"name\":\"read\",\"arguments\":\"{\\\"path\\\":\"}}]}}]}\n\n";
    let mut chat_stream = ResponseStream::new(
        io::Cursor::new(chat_partial),
        UpstreamApi::ChatCompletions,
        ToolContext::default(),
        "fixture".into(),
    );
    let mut first = [0u8; 4096];
    let n = chat_stream.read(&mut first).unwrap();
    assert!(n > 0);
    let first_text = String::from_utf8_lossy(&first[..n]);
    assert!(first_text.contains("response.created"), "{first_text}");

    let anth_partial = "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m1\",\"model\":\"claude\",\"usage\":{}}}\n\nevent: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"call-2\",\"name\":\"read\",\"input\":{}}}\n\n";
    let mut anth_stream = ResponseStream::new(
        io::Cursor::new(anth_partial),
        UpstreamApi::AnthropicMessages,
        ToolContext::default(),
        "fixture".into(),
    );
    let n = anth_stream.read(&mut first).unwrap();
    assert!(n > 0);
    let first_text = String::from_utf8_lossy(&first[..n]);
    assert!(first_text.contains("response.created"), "{first_text}");

    // 2. Gemini streams may carry standalone thoughtSignature parts without text/functionCall.
    let gem_input = concat!(
        "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"ok\"}]}}]}\n\n",
        "data: {\"candidates\":[{\"content\":{\"parts\":[{\"thoughtSignature\":\"sig-tail\"}]},\"finishReason\":\"STOP\"}]}\n\n"
    );
    let gem_output = streamed(UpstreamApi::Gemini, gem_input, ToolContext::default());
    let gem_events = events(&gem_output);
    assert_eq!(gem_events.last().unwrap()["type"], "response.completed");
}

#[test]
fn anthropic_adaptive_thinking_models_omit_budget_tokens_and_map_effort() {
    // 1. claude-opus-5-6 uses adaptive thinking with output_config.effort and NEVER budget_tokens.
    for (effort, expected) in [
        ("minimal", "low"),
        ("low", "low"),
        ("medium", "medium"),
        ("high", "high"),
        ("xhigh", "max"),
        ("max", "max"),
        ("ultra", "max"),
    ] {
        let converted = request(
            UpstreamApi::AnthropicMessages,
            json!({"model":"claude-opus-5-6","input":"solve this","reasoning":{"effort":effort}}),
        );
        assert_eq!(converted["thinking"], json!({"type":"adaptive"}), "effort={effort}");
        assert!(
            converted["thinking"].get("budget_tokens").is_none(),
            "adaptive model must not emit budget_tokens for effort={effort}"
        );
        assert_eq!(converted["output_config"]["effort"], expected, "effort={effort}");
        assert_eq!(converted["max_tokens"], 16384);
    }

    // Effort "none" disables thinking cleanly on adaptive models.
    let disabled = request(
        UpstreamApi::AnthropicMessages,
        json!({"model":"claude-opus-5-6","input":"hello","reasoning":{"effort":"none"}}),
    );
    assert!(disabled.get("thinking").is_none());
    assert!(disabled.get("output_config").is_none());
    assert_eq!(disabled["max_tokens"], 8192);

    // Explicit max_output_tokens is respected and structured output merges cleanly into output_config.
    let combined = request(
        UpstreamApi::AnthropicMessages,
        json!({
            "model": "claude-opus-5-6",
            "input": "return json",
            "max_output_tokens": 4000,
            "reasoning": {"effort": "high"},
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "answer",
                    "strict": true,
                    "schema": {"type": "object", "properties": {"ok": {"type": "boolean"}}}
                }
            }
        }),
    );
    assert_eq!(combined["max_tokens"], 4000);
    assert_eq!(combined["thinking"], json!({"type":"adaptive"}));
    assert_eq!(combined["output_config"]["effort"], "high");
    assert_eq!(
        combined["output_config"]["format"]["schema"]["type"],
        "object"
    );

    // Explicit temperature remains rejected when adaptive thinking is enabled.
    assert!(prepare(
        UpstreamApi::AnthropicMessages,
        &serde_json::to_vec(
            &json!({"model":"claude-opus-5-6","input":"x","temperature":0.2,"reasoning":{"effort":"high"}})
        )
        .unwrap(),
        false
    )
    .unwrap_err()
    .contains("temperature"));

    // 2. claude-sonnet-4-6 uses adaptive thinking without budget_tokens, and caps ultra/xhigh/max to high
    // because Anthropic rejects output_config.effort="max" on claude-sonnet-4-6.
    for model in ["claude-sonnet-4-6", "claude-sonnet-4-6-20260217"] {
        for (effort, expected) in [
            ("low", "low"),
            ("medium", "medium"),
            ("high", "high"),
            ("xhigh", "high"),
            ("max", "high"),
            ("ultra", "high"),
        ] {
            let converted = request(
                UpstreamApi::AnthropicMessages,
                json!({"model":model,"input":"hi","reasoning":{"effort":effort}}),
            );
            assert_eq!(converted["thinking"], json!({"type":"adaptive"}));
            assert!(converted["thinking"].get("budget_tokens").is_none());
            assert_eq!(
                converted["output_config"]["effort"], expected,
                "model={model} effort={effort}"
            );
        }
    }

    // 3. Versioned, dated, prefixed, and 5.x/4.6+ Opus/Sonnet names all use adaptive thinking.
    for model in [
        "claude-opus-4-6",
        "claude-opus-4-6-20260101",
        "anthropic/claude-opus-5-6",
        "claude-sonnet-5-6",
        "us.anthropic.claude-opus-4-6-v1:0",
        "claude-opus-4.6",
        "claude-5-opus",
    ] {
        let converted = request(
            UpstreamApi::AnthropicMessages,
            json!({"model":model,"input":"hi","reasoning":{"effort":"ultra"}}),
        );
        assert_eq!(
            converted["thinking"],
            json!({"type":"adaptive"}),
            "expected adaptive thinking for {model}"
        );
        assert!(converted["thinking"].get("budget_tokens").is_none());
        assert_eq!(converted["output_config"]["effort"], "max", "model={model}");
    }

    // 4. Legacy Claude models (< 4.6) retain budget_tokens and never exceed max_tokens / 2.
    for model in [
        "claude-sonnet-4-5-20250929",
        "claude-opus-4-5",
        "claude-opus-4-1-20250805",
        "claude-sonnet-4-20250514",
        "claude-3-7-sonnet-20250219",
    ] {
        let converted = request(
            UpstreamApi::AnthropicMessages,
            json!({"model":model,"input":"hi","max_output_tokens":32768,"reasoning":{"effort":"high"}}),
        );
        assert_eq!(
            converted["thinking"],
            json!({"type":"enabled","budget_tokens":8192}),
            "expected legacy budget_tokens for {model}"
        );
        assert!(converted.get("output_config").is_none());
        assert!(converted["thinking"]["budget_tokens"].as_u64().unwrap() < converted["max_tokens"].as_u64().unwrap());
    }
}

#[test]
fn anthropic_tool_input_schema_normalizes_top_level_combinators() {
    let body = json!({
        "model": "claude-opus-5-6",
        "input": "use tools",
        "tools": [
            {
                "type": "function",
                "name": "lookup_one_of",
                "description": "Lookup by ID or query",
                "parameters": {
                    "description": "Lookup params",
                    "oneOf": [
                        {
                            "title": "By ID",
                            "type": "object",
                            "properties": {
                                "mode": {"type": "string", "const": "id"},
                                "id": {"type": "string"}
                            },
                            "required": ["mode", "id"],
                            "additionalProperties": false
                        },
                        {
                            "title": "By Query",
                            "type": "object",
                            "properties": {
                                "mode": {"type": "string", "const": "query"},
                                "query": {"type": "string"}
                            },
                            "required": ["mode", "query"],
                            "additionalProperties": false
                        }
                    ]
                }
            },
            {
                "type": "function",
                "name": "nested_all_of",
                "description": "allOf wrapping oneOf",
                "parameters": {
                    "allOf": [
                        {
                            "type": "object",
                            "description": "Workspace scope",
                            "properties": {
                                "workspace": {"type": "string"}
                            },
                            "required": ["workspace"],
                            "additionalProperties": false
                        },
                        {
                            "oneOf": [
                                {
                                    "type": "object",
                                    "properties": {
                                        "pattern": {"type": "string"},
                                        "limit": {"type": "integer"}
                                    },
                                    "required": ["pattern"]
                                },
                                {
                                    "type": "object",
                                    "properties": {
                                        "glob": {"type": "string"},
                                        "limit": {"type": "integer"}
                                    },
                                    "required": ["glob"]
                                }
                            ]
                        }
                    ]
                }
            },
            {
                "type": "function",
                "name": "any_of_with_refs",
                "description": "anyOf with $defs/$ref and differing property types",
                "parameters": {
                    "$defs": {
                        "Base": {
                            "type": "object",
                            "properties": {
                                "target": {"type": "string"}
                            },
                            "required": ["target"]
                        }
                    },
                    "anyOf": [
                        {
                            "allOf": [
                                {"$ref": "#/$defs/Base"},
                                {
                                    "type": "object",
                                    "properties": {
                                        "value": {"type": "string"}
                                    },
                                    "required": ["value"]
                                }
                            ]
                        },
                        {
                            "allOf": [
                                {"$ref": "#/$defs/Base"},
                                {
                                    "type": "object",
                                    "properties": {
                                        "value": {"type": "integer"}
                                    },
                                    "required": ["value"]
                                }
                            ]
                        }
                    ]
                }
            },
            {
                "type": "function",
                "name": "any_of_nullable",
                "description": "Object or null",
                "parameters": {
                    "anyOf": [
                        {
                            "type": "object",
                            "properties": {"flag": {"type": "boolean"}},
                            "required": ["flag"]
                        },
                        {"type": "null"}
                    ]
                }
            },
            {
                "type": "function",
                "name": "malformed_schema",
                "description": "Broken schema",
                "parameters": "not-an-object"
            },
            {
                "type": "function",
                "name": "cyclic_ref",
                "description": "Self-referencing schema",
                "parameters": {
                    "$defs": {
                        "Loop": {
                            "type": "object",
                            "properties": {"id": {"type": "string"}},
                            "allOf": [{"$ref": "#/$defs/Loop"}]
                        }
                    },
                    "$ref": "#/$defs/Loop"
                }
            },
            {
                "type": "function",
                "name": "nested_property_any_of",
                "description": "Property-level anyOf stays intact",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "filter": {
                            "anyOf": [
                                {"type": "string"},
                                {"type": "array", "items": {"type": "string"}}
                            ]
                        }
                    },
                    "required": ["filter"]
                }
            },
            {
                "type": "function",
                "name": "required_only_one_of",
                "description": "Properties at top level with required-only oneOf branches",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": {"type": "string"},
                        "file_path": {"type": "string"},
                        "timeout": {"type": "integer"}
                    },
                    "additionalProperties": false,
                    "oneOf": [
                        {"required": ["url"]},
                        {"required": ["file_path"]}
                    ]
                }
            }
        ]
    });

    let converted = request(UpstreamApi::AnthropicMessages, body);
    let tools = converted["tools"].as_array().unwrap();
    for tool in tools {
        let schema = &tool["input_schema"];
        assert_eq!(schema["type"], "object", "tool={}", tool["name"]);
        assert!(schema["properties"].is_object(), "tool={}", tool["name"]);
        assert!(schema.get("oneOf").is_none(), "tool={}", tool["name"]);
        assert!(schema.get("allOf").is_none(), "tool={}", tool["name"]);
        assert!(schema.get("anyOf").is_none(), "tool={}", tool["name"]);
        assert!(schema.get("$ref").is_none(), "tool={}", tool["name"]);
    }

    // 1. lookup_one_of: properties merged, discriminated mode merged to enum, required intersected to ["mode"]
    let one_of = &tools[0]["input_schema"];
    assert_eq!(
        one_of["properties"]["mode"],
        json!({"type": "string", "enum": ["id", "query"]})
    );
    assert_eq!(one_of["properties"]["id"]["type"], "string");
    assert_eq!(one_of["properties"]["query"]["type"], "string");
    assert_eq!(one_of["required"], json!(["mode"]));
    assert_eq!(one_of["additionalProperties"], false);
    assert!(one_of["description"]
        .as_str()
        .unwrap()
        .contains("By ID (required: mode, id)"));

    // 2. nested_all_of: workspace required + pattern/glob/limit merged, additionalProperties preserved
    let nested = &tools[1]["input_schema"];
    assert_eq!(nested["required"], json!(["workspace"]));
    assert!(nested["properties"].get("workspace").is_some());
    assert!(nested["properties"].get("pattern").is_some());
    assert!(nested["properties"].get("glob").is_some());
    assert!(nested["properties"].get("limit").is_some());
    assert_eq!(nested["additionalProperties"], false);
    assert!(nested["description"]
        .as_str()
        .unwrap()
        .contains("Workspace scope"));

    // 3. any_of_with_refs: $ref resolved in both branches, target + value both required, value uses property-level anyOf
    let with_refs = &tools[2]["input_schema"];
    assert_eq!(with_refs["properties"]["target"]["type"], "string");
    assert_eq!(
        with_refs["properties"]["value"],
        json!({"anyOf": [{"type": "string"}, {"type": "integer"}]})
    );
    assert_eq!(with_refs["required"], json!(["target", "value"]));
    assert!(with_refs.get("$defs").is_some());

    // 4. any_of_nullable: non-object null branch clears required intersection while retaining object property
    let nullable = &tools[3]["input_schema"];
    assert_eq!(nullable["properties"]["flag"]["type"], "boolean");
    assert!(nullable.get("required").is_none());

    // 5. malformed_schema: graceful fallback
    assert_eq!(
        tools[4]["input_schema"],
        json!({"type": "object", "properties": {}})
    );

    // 6. cyclic_ref: terminates safely and keeps resolved property
    assert_eq!(tools[5]["input_schema"]["properties"]["id"]["type"], "string");

    // 7. nested_property_any_of: property-level anyOf is untouched
    assert_eq!(
        tools[6]["input_schema"]["properties"]["filter"]["anyOf"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // 8. required_only_one_of: top-level properties and additionalProperties preserved, required cleared, hints added
    let req_only = &tools[7]["input_schema"];
    assert_eq!(req_only["properties"]["url"]["type"], "string");
    assert_eq!(req_only["properties"]["file_path"]["type"], "string");
    assert_eq!(req_only["properties"]["timeout"]["type"], "integer");
    assert_eq!(req_only["additionalProperties"], false);
    assert!(req_only.get("required").is_none());
    assert!(req_only["description"]
        .as_str()
        .unwrap()
        .contains("required: url"));
    assert!(req_only["description"]
        .as_str()
        .unwrap()
        .contains("required: file_path"));
}

#[test]
fn anthropic_skips_unsigned_and_foreign_reasoning_while_preserving_signed_history() {
    let signed_thinking = encode_thinking(&json!({
        "protocol": "anthropic",
        "block": {"type": "thinking", "thinking": "checked diff", "signature": "sig-valid-1"}
    }));
    let redacted_thinking = encode_thinking(&json!({
        "protocol": "anthropic",
        "block": {"type": "redacted_thinking", "data": "redacted-blob-1"}
    }));
    let unsigned_anthropic_thinking = encode_thinking(&json!({
        "protocol": "anthropic",
        "block": {"type": "thinking", "thinking": "missing signature"}
    }));
    let gemini_thinking = encode_thinking(&json!({
        "protocol": "gemini",
        "parts": [{"text": "gemini thought", "thought": true, "thoughtSignature": "gem-sig"}]
    }));

    // Mixed history: Turn 1 DeepSeek (unsigned summary + tool_use), Turn 2 OpenAI (opaque encrypted_content),
    // Turn 3 Gemini (bridge gemini payload + unsigned reasoning-only turn), Turn 4 Anthropic (signed + redacted + tool_use).
    let body = json!({
        "model": "claude-opus-5-6",
        "reasoning": {"effort": "high"},
        "input": [
            {"role": "user", "content": "check status"},
            {"type": "reasoning", "summary": [{"type": "summary_text", "text": "deepseek reasoning"}]},
            {"type": "function_call", "call_id": "call-ds", "name": "read", "arguments": "{\"path\":\"a\"}"},
            {"type": "function_call_output", "call_id": "call-ds", "output": "ok-a"},
            {"role": "assistant", "content": "checked a"},
            {"role": "user", "content": "next step"},
            {"type": "reasoning", "encrypted_content": "gAAAAABn-openai-opaque", "summary": [{"type": "summary_text", "text": "openai reasoning"}]},
            {"role": "assistant", "content": "openai reply"},
            {"role": "user", "content": "switch again"},
            {"type": "reasoning", "encrypted_content": gemini_thinking},
            {"type": "reasoning", "encrypted_content": unsigned_anthropic_thinking},
            {"role": "assistant", "content": ""},
            {"role": "user", "content": "run final check"},
            {"type": "reasoning", "encrypted_content": signed_thinking},
            {"type": "reasoning", "encrypted_content": redacted_thinking},
            {"type": "function_call", "call_id": "call-claude", "name": "read", "arguments": "{\"path\":\"b\"}"},
            {"type": "function_call_output", "call_id": "call-claude", "output": "ok-b"}
        ]
    });

    let converted = request(UpstreamApi::AnthropicMessages, body);
    let messages = converted["messages"].as_array().unwrap();

    // Every message must have non-empty content and no empty text blocks.
    for msg in messages {
        let blocks = msg["content"].as_array().unwrap();
        assert!(!blocks.is_empty(), "empty message emitted: {msg}");
        for block in blocks {
            if block["type"] == "text" {
                assert!(!block["text"].as_str().unwrap().is_empty(), "empty text block: {msg}");
            }
        }
    }

    // Turn 1: unsigned DeepSeek reasoning skipped, tool_use & tool_result & assistant text preserved.
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(messages[1]["role"], "assistant");
    assert_eq!(messages[1]["content"], json!([{"type":"tool_use","id":"call-ds","name":"read","input":{"path":"a"}}]));
    assert_eq!(messages[2]["role"], "user");
    assert_eq!(messages[2]["content"][0]["tool_use_id"], "call-ds");
    assert_eq!(messages[3]["role"], "assistant");
    assert_eq!(messages[3]["content"], json!([{"type":"text","text":"checked a"}]));

    // Turn 2: opaque OpenAI reasoning skipped, assistant text preserved.
    assert_eq!(messages[4]["role"], "user");
    assert_eq!(messages[5]["role"], "assistant");
    assert_eq!(messages[5]["content"], json!([{"type":"text","text":"openai reply"}]));

    // Turn 3: Gemini + unsigned Anthropic reasoning + empty assistant text produced NO empty assistant message,
    // so the two user messages merged cleanly into one user message.
    assert_eq!(messages[6]["role"], "user");
    assert_eq!(
        messages[6]["content"],
        json!([
            {"type":"text","text":"switch again"},
            {"type":"text","text":"run final check"}
        ])
    );

    // Turn 4: signed Anthropic thinking + redacted_thinking + tool_use preserved in exact order.
    assert_eq!(messages[7]["role"], "assistant");
    assert_eq!(messages[7]["content"][0]["type"], "thinking");
    assert_eq!(messages[7]["content"][0]["signature"], "sig-valid-1");
    assert_eq!(messages[7]["content"][1]["type"], "redacted_thinking");
    assert_eq!(messages[7]["content"][1]["data"], "redacted-blob-1");
    assert_eq!(messages[7]["content"][2]["type"], "tool_use");
    assert_eq!(messages[7]["content"][2]["id"], "call-claude");
    assert_eq!(messages[8]["role"], "user");
    assert_eq!(messages[8]["content"][0]["tool_use_id"], "call-claude");

    // Trailing active tool-use turn begins with a signed Anthropic thinking block, so adaptive thinking stays ON.
    assert_eq!(converted["thinking"], json!({"type":"adaptive"}));
    assert_eq!(converted["output_config"]["effort"], "high");

    // Mid-tool-loop failover directly after an unsigned provider's tool_use/tool_result:
    // omits foreign reasoning, keeps tool_use/tool_result, and safely disables thinking for this
    // recovery turn so Anthropic does not reject with "Expected thinking or redacted_thinking, but found tool_use".
    let mid_loop = request(
        UpstreamApi::AnthropicMessages,
        json!({
            "model": "claude-opus-5-6",
            "reasoning": {"effort": "high"},
            "input": [
                {"role": "user", "content": "run ls"},
                {"type": "reasoning", "summary": [{"type": "summary_text", "text": "deepseek thought"}]},
                {"type": "function_call", "call_id": "call-1", "name": "exec", "arguments": "{}"},
                {"type": "function_call_output", "call_id": "call-1", "output": "README.md"}
            ]
        }),
    );
    assert_eq!(mid_loop["messages"][1]["content"][0]["type"], "tool_use");
    assert_eq!(mid_loop["messages"][2]["content"][0]["type"], "tool_result");
    assert!(mid_loop.get("thinking").is_none());
    assert!(mid_loop.get("output_config").is_none());
}
