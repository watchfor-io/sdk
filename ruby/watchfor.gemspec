# frozen_string_literal: true

require_relative "lib/watchfor/version"

Gem::Specification.new do |spec|
  spec.name = "watchfor"
  spec.version = Watchfor::VERSION
  spec.authors = ["WatchFor"]
  spec.email = ["hello@watchfor.io"]

  spec.summary = "Official Ruby SDK + CLI for WatchFor — uptime & infrastructure monitoring."
  spec.description = "Zero-dependency Ruby client for the WatchFor REST API " \
                     "(monitors, alert rules, incidents, maintenance windows) plus a `watchfor` CLI."
  spec.homepage = "https://watchfor.io"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.0"

  spec.metadata["homepage_uri"] = spec.homepage
  spec.metadata["documentation_uri"] = "https://watchfor.io/docs/api"
  spec.metadata["changelog_uri"] = "https://github.com/watchfor-io/sdk/blob/main/CHANGELOG.md"
  spec.metadata["source_code_uri"] = "https://github.com/watchfor-io/sdk/tree/main/ruby"
  spec.metadata["bug_tracker_uri"] = "https://github.com/watchfor-io/sdk/issues"
  spec.metadata["rubygems_mfa_required"] = "true"

  spec.files = Dir["lib/**/*.rb", "exe/*", "README.md", "LICENSE"]
  spec.bindir = "exe"
  spec.executables = ["watchfor"]
  spec.require_paths = ["lib"]
end
