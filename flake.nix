{
  description = "Dialogue — dev environment, package, NixOS module and demo VM";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    # oh-my-pi (omp): the agent every workspace, preview setup and COMMIT runs.
    llm-agents.url = "git+https://github.com/numtide/llm-agents.nix?shallow=1";
    llm-agents.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs =
    { nixpkgs, llm-agents, ... }:
    let
      lib = nixpkgs.lib;
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        # No x86_64-darwin: llm-agents has no omp for it.
        "aarch64-darwin"
      ];
      linuxSystems = builtins.filter (lib.hasSuffix "-linux") systems;
      forAllSystems = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system} system);
      # Local macOS uses the upstream standalone release with its native modules.
      omp = system:
        if system != "aarch64-darwin" then llm-agents.packages.${system}.omp
        else let
          pkgs = nixpkgs.legacyPackages.${system};
          version = "19.2.1";
          binary = pkgs.fetchurl {
            url = "https://github.com/can1357/oh-my-pi/releases/download/v${version}/omp-darwin-arm64";
            sha256 = "43943119837612b2da72250ab7efe22ff8ca239eabebd4f702f34e3a144fdd3d";
          };
        in pkgs.runCommand "omp-${version}" {} ''
          install -Dm755 ${binary} "$out/bin/omp"
        '';
      package = system: nixpkgs.legacyPackages.${system}.callPackage ./nix/package.nix { omp = omp system; };
      vm =
        system:
        (lib.nixosSystem {
          inherit system;
          modules = [
            ./nix/vm.nix
            { services.dialogue.package = package system; }
          ];
        }).config.system.build.vm;
      # `nix run .#vm`: stage ./.env (if present) plus OPENROUTER_API_KEY from
      # the current environment into a private directory the VM mounts at
      # /run/dialogue-env, then boot.
      runVm =
        system:
        nixpkgs.legacyPackages.${system}.writeShellApplication {
          name = "run-dialogue-vm";
          text = ''
            DIALOGUE_VM_ENV_DIR="$(mktemp -d)"
            export DIALOGUE_VM_ENV_DIR
            trap 'rm -rf "$DIALOGUE_VM_ENV_DIR"' EXIT
            {
              # Keep the VM's own origin/mode instead of copying local dev values.
              if [ -f .env ]; then
                sed '/^[[:space:]]*\(export[[:space:]]\+\)\?\(DIALOGUE_ORIGIN\|DIALOGUE_MODE\|NODE_ENV\)[[:space:]]*=/d' .env
              fi
              [ -n "''${OPENROUTER_API_KEY:-}" ] && printf 'OPENROUTER_API_KEY=%s\n' "$OPENROUTER_API_KEY"
              true
            } > "$DIALOGUE_VM_ENV_DIR/env"
            exec ${vm system}/bin/run-nixos-vm "$@"
          '';
        };
    in
    {
      packages = forAllSystems (pkgs: system: {
        default = package system;
      } // lib.optionalAttrs (lib.hasSuffix "-linux" system) { vm = vm system; run-vm = runVm system; });
      devShells = forAllSystems (pkgs: system: { default = import ./nix/devshell.nix { inherit pkgs; omp = omp system; }; });
      nixosModules.default = ./nix/module.nix;
      apps = lib.genAttrs linuxSystems (system: {
        vm = {
          type = "app";
          program = lib.getExe (runVm system);
        };
      });
    };
}
