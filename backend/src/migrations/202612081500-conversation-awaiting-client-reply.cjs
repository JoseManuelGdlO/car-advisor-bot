"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn("conversations", "awaiting_client_reply", {
      type: Sequelize.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    });
    await queryInterface.addColumn("conversations", "pending_outbound_text", {
      type: Sequelize.TEXT,
      allowNull: true,
    });
    await queryInterface.addColumn("conversations", "pending_outbound_from", {
      type: Sequelize.STRING(20),
      allowNull: true,
    });
    await queryInterface.addColumn("conversations", "pending_outbound_by_user_id", {
      type: Sequelize.UUID,
      allowNull: true,
    });
    await queryInterface.addColumn("conversations", "pending_outbound_error", {
      type: Sequelize.TEXT,
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn("conversations", "pending_outbound_error");
    await queryInterface.removeColumn("conversations", "pending_outbound_by_user_id");
    await queryInterface.removeColumn("conversations", "pending_outbound_from");
    await queryInterface.removeColumn("conversations", "pending_outbound_text");
    await queryInterface.removeColumn("conversations", "awaiting_client_reply");
  },
};
