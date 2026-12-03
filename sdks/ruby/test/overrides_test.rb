# frozen_string_literal: true

require_relative "support"
require "stringio"

class OverridesTest < Minitest::Test
  include Support

  CONTEXT = { "key" => "u" }.freeze
  SILENT = ->(_message) {}

  def nowhere(**)
    client = Toggleslash.create(url: "http://127.0.0.1:1", sdk_key: "k", stream: false, poll_interval: 60,
                                flush_interval: 60, request_timeout: 1, **)
    (@made ||= []) << client
    client
  end

  def teardown
    (@made || []).each(&:close)
    super
  end

  def test_the_name_is_the_prefix_and_the_uppercased_key
    assert_equal "TGL_FLAG_CHECKOUT", Toggleslash::Overrides.name("checkout")
    assert_equal "TGL_FLAG_CHECKOUT2", Toggleslash::Overrides.name("Checkout2")
  end

  def test_every_character_outside_a_to_z_and_0_to_9_is_an_underscore
    assert_equal "TGL_FLAG_NEW_CHECKOUT_V2", Toggleslash::Overrides.name("new-checkout.v2")
    assert_equal "TGL_FLAG_A_B_C", Toggleslash::Overrides.name("a b/c")
    assert_equal "TGL_FLAG_CAF_", Toggleslash::Overrides.name("café")
    assert_equal "TGL_FLAG_STRA_E", Toggleslash::Overrides.name("straße")
  end

  def test_a_character_outside_the_bmp_is_two_utf16_units_so_two_underscores
    assert_equal "TGL_FLAG_GO__", Toggleslash::Overrides.name("go\u{1F680}")
  end

  def test_keys_that_differ_only_in_separators_share_a_name
    assert_equal Toggleslash::Overrides.name("new-checkout"), Toggleslash::Overrides.name("new_checkout")
  end

  def test_json_is_read
    parse = Toggleslash::Overrides.method(:parse)
    assert_equal true, parse.call("true")
    assert_equal false, parse.call("false")
    assert_in_delta 12.5, parse.call("12.5")
    assert_equal 1, parse.call("1")
    assert_equal "on", parse.call('"on"')
    assert_nil parse.call("null")
    assert_equal({ "max" => 3 }, parse.call(' { "max": 3 } '))
    assert_equal [1, 2], parse.call("[1,2]")
  end

  def test_anything_that_is_not_json_is_the_string_written
    ["on", "True", "yes", "", "{max:3}", "NaN", "\u{FEFF}true"].each do |text|
      assert_equal text, Toggleslash::Overrides.parse(text)
    end
  end

  def test_only_tgl_flag_variables_with_a_name_after_the_prefix_are_read
    read = Toggleslash::Overrides.read(
      "TGL_FLAG_CHECKOUT" => "false", "TGL_FLAG_" => "true", "tgl_flag_legacy" => "true", "PATH" => "/usr/bin"
    )
    assert_equal({ "TGL_FLAG_CHECKOUT" => false }, read)
  end

  def test_the_warning_names_the_variables_once_and_never_a_value
    warnings = []
    client = nowhere(env: { "TGL_FLAG_LEGACY" => '"secret-value"', "TGL_FLAG_CHECKOUT" => "false", "HOME" => "/x" },
                     on_warning: ->(message) { warnings << message })
    client.variation("checkout", CONTEXT, true)
    assert_equal ["toggleslash: environment overrides set: TGL_FLAG_CHECKOUT, TGL_FLAG_LEGACY"], warnings
    refute_includes warnings.join, "secret-value"
  end

  def test_no_warning_without_a_variable_or_with_overrides_off
    warnings = []
    nowhere(env: {}, on_warning: ->(message) { warnings << message })
    off = nowhere(env: { "TGL_FLAG_CHECKOUT" => "false" }, overrides: false,
                  on_warning: ->(message) { warnings << message })
    assert_empty warnings
    assert_equal "NOT_READY", off.variation_detail("checkout", CONTEXT, true).reason.code
  end

  def test_the_default_reads_the_process_environment_and_writes_one_line_to_stderr
    saved = $stderr
    $stderr = StringIO.new
    ENV["TGL_FLAG_CHECKOUT"] = "false"
    client = nowhere
    written = $stderr.string
  ensure
    $stderr = saved
    ENV.delete("TGL_FLAG_CHECKOUT")
    assert_equal "toggleslash: environment overrides set: TGL_FLAG_CHECKOUT\n", written
    assert_equal false, client.variation("checkout", CONTEXT, true)
  end

  def test_an_override_answers_before_any_ruleset
    client = nowhere(env: { "TGL_FLAG_CHECKOUT" => "false" }, on_warning: SILENT)
    detail = client.variation_detail("checkout", CONTEXT, true)
    assert_equal [false, nil, "OVERRIDE"], [detail.value, detail.variation_index, detail.reason.kind]
    assert_equal "NOT_READY", client.variation_detail("legacy", CONTEXT, true).reason.code
    mismatch = client.variation_detail("checkout", CONTEXT, "x")
    assert_equal %w[x TYPE_MISMATCH], [mismatch.value, mismatch.reason.code]
  end

  def test_the_integer_accessor_applies_its_rule_to_an_override
    client = nowhere(env: { "TGL_FLAG_LIMIT" => "3.0", "TGL_FLAG_HALF" => "2.5" }, on_warning: SILENT)
    whole = client.int_variation_detail("limit", CONTEXT, 1)
    assert_equal 3, whole.value
    assert_kind_of Integer, whole.value
    assert_equal "TYPE_MISMATCH", client.int_variation_detail("half", CONTEXT, 1).reason.code
  end

  def test_an_on_warning_that_raises_is_ignored
    client = nowhere(env: { "TGL_FLAG_CHECKOUT" => "false" }, on_warning: ->(_message) { raise "boom" })
    assert_equal false, client.variation("checkout", CONTEXT, true)
  end

  def test_a_served_object_is_frozen
    client = nowhere(env: { "TGL_FLAG_LIMITS" => '{"max":[1]}' }, on_warning: SILENT)
    value = client.variation("limits", CONTEXT, {})
    assert_predicate value, :frozen?
    assert_predicate value["max"], :frozen?
  end

  def test_a_ready_client_reports_the_first_equal_variation_of_an_override
    server = build_server
    server.serve_ruleset(FakeServer.ruleset(FakeServer.flag("plan", [false, "x", "x"], 0),
                                            FakeServer.flag("theme", %w[a b], 0)))
    client = build_client(server, env: { "TGL_FLAG_PLAN" => "x", "TGL_FLAG_THEME" => "c" }, on_warning: SILENT)
    assert client.ready
    equal = client.variation_detail("plan", CONTEXT, "fallback")
    assert_equal ["x", 1, "OVERRIDE"], [equal.value, equal.variation_index, equal.reason.kind]
    unequal = client.variation_detail("theme", CONTEXT, "fallback")
    assert_equal ["c", nil, "OVERRIDE"], [unequal.value, unequal.variation_index, unequal.reason.kind]
  end
end
